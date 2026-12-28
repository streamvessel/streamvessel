import { Injectable } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { catchError, from, map, mergeMap, Observable, of, switchMap, throwError, toArray } from 'rxjs';
import { Connector, FolderListing, ListOptions } from '../connector';
import { ConnectorCapabilities, ItemCapabilities, NO_CAPABILITIES } from '../capabilities';
import { ConnectionScope } from '../../common/connection-scope';
import { ExplorerItem, parentOf } from '../../common/explorer-item';
import { S3Object } from '../../service/dto/s3-object';
import { StoredFile, WrittenFile } from '../../service/dto/stored-file';
import { ListPage } from '../../service/dto/list-page';
import { ObjectMetadata } from '../../service/dto/ObjectMetadata';
import { BatchPresignResult } from '../../service/dto/BatchPresignResult';
import { FileCopiedMoved } from '../../file-actions/file-copy-move/FileCopiedMoved';
import { UploadingFile } from '../../service/dto/uploading-file';
import { UploadOutcome } from '../upload-progress';
import { folderOnlyFor } from '../folder-only';
import { UnsupportedByConnector } from '../../service/dto/unsupported-by-connector';
import { UnfinishedUpload, UnfinishedUploadParts } from '../../service/dto/unfinished-upload';
import { BucketExposure } from '../../service/dto/bucket-exposure';
import { BucketSizeChunk, BucketMetrics } from '../../service/dto/bucket-size';
import { GitHubNotSignedIn } from './github-token.store';
import { CONTENT_LABEL, CONTENT_ORIGINS, CONTENT_REASON, GitHubApiService, LFS_MAX_BYTES,
    LfsPointer, LfsPointerFile, refusesEverything } from './github-api.service';
import { PackagedOriginAccessService } from '../../../../service/packaged-origin-access.service';
import { HostGrantDeniedError } from '../../../../service/client-token';
import { GitHubCodeService, GitHubEntry } from './github-code.service';
import { GitHubReleasesService } from './github-releases.service';
import { GitHubLfsService } from './github-lfs.service';
import { GitHubArtifact, GitHubArtifactsService, UNATTRIBUTED_RUN } from './github-artifacts.service';
import { childId, GITHUB_SURFACES, GitHubId, GitHubSurface, parseGitHubId, refFolderId, surfaceFolderId }
    from './github-id';
import { getFileExtension } from '../../common/key-path';
import { artifactProperties, assetProperties, codeProperties } from './github-properties';
import { PlacePermission } from '../../common/access-level';
import { compareEntries } from '../../common/entry-sort';
import { LocationAddresses } from '../location-addresses';
import { gitHubLocationAddresses } from './github-location-addresses';

interface Installation {
    id: number;
}

interface Repository {
    full_name: string;
}

interface InstallationsPage {
    installations: Installation[];
}

interface RepositoriesPage {
    repositories: Repository[];
}

/** A release asset is served as bytes; an artifact's zip is not, and refuses this. */
const ASSET_BYTES = 'application/octet-stream';
const ARTIFACT_ZIP = 'application/vnd.github+json';

/** Nothing here can change a repository, and the listing says so on every row. */
const READ_ONLY: PlacePermission = 'READ';

/** What the contents API answers a path in the tree it will not describe: a file over 100 MB
 *  (403), a media type it will not serve for that path (406, 415). */
const CANNOT_DESCRIBE = new Set([403, 406, 415]);

/** A repository can be read; nothing that changes one can be done. */
const GITHUB_CAPABILITIES: ConnectorCapabilities = Object.freeze({
    ...NO_CAPABILITIES,
    view: true,
    properties: true,
    copy: true,
    download: true,
    addRoot: false,
    // Reads a repository; never commits to one.
    write: false,
    editProperties: false,
    emptyFoldersVanish: true,
    stopFolderDelete: false,
});

/** A repository is a root, and its ids are relative to it. */
@Injectable({ providedIn: 'root' })
export class GitHubConnector implements Connector {

    constructor(private api: GitHubApiService,
                private code: GitHubCodeService,
                private releases: GitHubReleasesService,
                private artifacts: GitHubArtifactsService,
                private lfs: GitHubLfsService,
                private origins: PackagedOriginAccessService) {
    }

    capabilities(): ConnectorCapabilities {
        return GITHUB_CAPABILITIES;
    }

    itemCapabilities(item: ExplorerItem): ItemCapabilities {
        const id = parseGitHubId(item.id);
        // A folder inside a branch, a release or a run can be walked; a whole surface
        // cannot, and neither can the repository itself.
        if (item.isFolder) {
            return id?.ref ? { view: false } : { view: false, copy: false, download: false };
        }
        // Only a file under code/ can be opened: a release asset and an artifact arrive as
        // a stream from a redirect, which the viewer has no way to show.
        return id?.surface === 'code' ? {} : { view: false };
    }

    /** Read live: GitHub is the only authority on what an installation covers, and the
     *  user changes it there, so a stored copy could only go stale. */
    listRoots(connectionId: string): Observable<string[]> {
        return this.api.drain<Installation, InstallationsPage>(
            connectionId, '/user/installations', b => b.installations).pipe(
            switchMap(installations => from(installations).pipe(
                mergeMap(i => this.repositoriesOf(connectionId, i.id)),
                toArray())),
            map(lists => [...new Set(lists.flat().map(r => r.full_name))].sort()),
        );
    }

    // One suspended or unreadable installation must not blank the whole list. A refused
    // sign-in is not per-installation, so it still surfaces.
    private repositoriesOf(connectionId: string, id: number): Observable<Repository[]> {
        return this.api.drain<Repository, RepositoriesPage>(
            connectionId, `/user/installations/${id}/repositories`, b => b.repositories,
            // A refusal that is not per-installation must not read as an empty install: a
            // rate limit applies to every one of them, and an empty list looks like the
            // app was uninstalled.
        ).pipe(catchError(e => e instanceof GitHubNotSignedIn || refusesEverything(e)
            ? throwError(() => e)
            : of([])));
    }

    private inCode<T>(id: string, read: (ref: string, path: string) => Observable<T>): Observable<T> {
        const parsed = parseGitHubId(id);
        return parsed?.surface === 'code' && parsed.ref && parsed.path
            ? read(parsed.ref, parsed.path)
            : this.refuse<T>(`read '${id}'`);
    }

    /** A record the listing said was there and the read did not find. */
    private found<T>(record: T | undefined, name: string): Observable<T> {
        return record ? of(record) : this.refuse<T>(`describe '${name}', which has gone`);
    }

    private refuse<T>(operation: string): Observable<T> {
        return throwError(() => new UnsupportedByConnector(operation, 'github'));
    }

    private codeBytes(scope: ConnectionScope, ref: string, path: string): Observable<Blob> {
        return this.code.bytes(scope.connectionId, scope.rootId, ref, path);
    }

    /**
     * A path under `code/<ref>/`, from the contents API: one request where the folder's listing
     * would read a whole tree. The surfaces, refs, releases and artifacts are answered by
     * their listings, which the caller pages instead. A file asked for with a trailing slash is not
     * there (`folderOnlyFor`).
     */
    item(scope: ConnectionScope, id: string): Observable<ExplorerItem | undefined> {
        const bare = id.replace(/\/$/, '');
        const parsed = parseGitHubId(bare);
        if (parsed?.surface !== 'code' || !parsed.ref || !parsed.path) {
            return this.refuse('item');
        }
        const parentId = parentOf(bare);
        return this.code.item(scope.connectionId, scope.rootId, parsed.ref, parsed.path).pipe(
            map(entry => entry ? fileOrFolderRow(parentId, displayOf(parentId), entry) : undefined),
            folderOnlyFor(id),
            // A path the contents API will not describe (a 403 for a file over 100 MB, a media
            // type it refuses) is still in the tree, so the caller pages for it. A rate limit
            // or a sign-in stays an error: paging would only meet it again.
            catchError(error => error instanceof HttpErrorResponse && CANNOT_DESCRIBE.has(error.status)
                && !refusesEverything(error)
                ? this.refuse<ExplorerItem | undefined>('item')
                : throwError(() => error)));
    }

    listItems(scope: ConnectionScope, parentId: string, opts?: ListOptions): Observable<FolderListing> {
        return this.rows(scope, parentId).pipe(map(rows => ({
            rows: opts?.foldersOnly ? rows.filter(r => r.isFolder) : rows,
            // Without this the connection reads as unrestricted, and the Explorer offers
            // Upload and New folder on a connector that refuses both.
            folderPermission: READ_ONLY,
        })));
    }

    // Both answer with keys, and the tree-table builds the names it shows by splitting one,
    // so a branch called feature/x would render as 'feature%2Fx' and address the wrong one.
    // Browsing goes through listItems, which carries a name of its own.
    //
    // Their refusals are worded for a reader rather than a caller: the toolbar builds
    // capabilities without an item and a drag consults none, so these reach the screen.
    list(_scope: ConnectionScope, _parentId: string, _opts?: ListOptions): Observable<S3Object[]> {
        return this.refuse('show a repository in this view');
    }

    /**
     * What a folder copy walks. Unlike `list`, nothing here turns a key back into a name
     * for display — the transfer only needs ids it can fetch — so the objection that keeps
     * `list` refused does not apply.
     */
    listPaged(scope: ConnectionScope, parentId: string, _startToken?: string): Observable<ListPage> {
        const id = parseGitHubId(parentId);
        if (!id?.ref) {
            return this.refuse(
                'copy a whole repository at once — open a branch, a release or a run first');
        }
        const at = refFolderId(id.surface, id.ref);
        switch (id.surface) {
            case 'code':
                return this.code.filesUnder(scope.connectionId, scope.rootId, id.ref, id.path ?? '')
                    .pipe(map(entries => page(entries.map(e =>
                        object(scope, at + e.path, e.size)))));
            case 'releases':
                return this.releases.release(scope.connectionId, scope.rootId, Number(id.ref))
                    .pipe(map(release => page(release.assets.map(a =>
                        object(scope, at + a.name, a.size, a.updatedAt)))));
            case 'artifacts':
                // An expired artifact is listed rather than dropped: it fails on its own
                // row with a reason, where dropping it reports a copy that left files behind.
                return this.oneRun(scope, Number(id.ref)).pipe(map(list => page(
                    list.map(a => object(scope, at + a.name, a.size, a.createdAt)))));
            default:
                return this.refuse(`copy '${parentId}'`);
        }
    }

    ancestors(scope: ConnectionScope, folderId: string): Observable<ExplorerItem[]> {
        const id = parseGitHubId(folderId);
        return (id?.ref ? this.refLabel(scope, id.surface, id.ref) : of('')).pipe(map(label => {
            // The repository is the scope root, so it is named but its display path is
            // empty: everything below is written relative to it.
            const chain: ExplorerItem[] = [folderRow('', '', '', scope.rootId, { displayPath: '' })];
            const descend = (into: string, shown: string) => {
                const parent = chain[chain.length - 1];
                chain.push(folderRow(parent.id, parent.displayPath, into, shown));
            };
            if (!id) {
                return chain;
            }
            descend(surfaceFolderId(id.surface), id.surface);
            if (id.ref) {
                descend(refFolderId(id.surface, id.ref), label);
            }
            for (const name of (id.path ?? '').split('/').filter(Boolean)) {
                descend(childId(chain[chain.length - 1].id, name, true), name);
            }
            return chain;
        }));
    }

    /** A page on github.com. A release is asked for its page, which its id does not name. */
    locationAddresses(scope: ConnectionScope, folderId: string): Observable<LocationAddresses | undefined> {
        const id = parseGitHubId(folderId);
        if (id?.surface === 'releases' && id.ref !== undefined) {
            return this.releases.release(scope.connectionId, scope.rootId, Number(id.ref)).pipe(
                map(release => gitHubLocationAddresses(scope.rootId, folderId, release.htmlUrl)),
                catchError(() => of(undefined)));
        }
        return of(gitHubLocationAddresses(scope.rootId, folderId));
    }

    /**
     * A branch is its own name, but a release and a run are addressed by numbers the user
     * never sees, so the trail has to ask what they are called. It falls back to the number
     * rather than failing: a breadcrumb is not worth losing the folder over.
     */
    private refLabel(scope: ConnectionScope, surface: GitHubSurface,
                     ref: string): Observable<string> {
        const named = surface === 'releases'
            ? this.releases.release(scope.connectionId, scope.rootId, Number(ref))
                .pipe(map(release => release.label))
            : surface === 'artifacts'
                ? this.artifacts.runs(scope.connectionId, scope.rootId).pipe(
                    map(runs => runs.find(r => r.id === Number(ref))?.label ?? ref))
                : of(ref);
        return named.pipe(catchError(() => of(ref)));
    }

    private rows(scope: ConnectionScope, parentId: string): Observable<ExplorerItem[]> {
        const id = parseGitHubId(parentId);
        const at = displayOf(parentId);
        if (!id) {
            return of(GITHUB_SURFACES.map((s, i) =>
                folderRow(parentId, at, surfaceFolderId(s), s, { rank: i })));
        }
        switch (id.surface) {
            case 'code':
                return this.codeRows(scope, parentId, at, id);
            case 'releases':
                return this.releaseRows(scope, parentId, at, id);
            case 'artifacts':
                return this.artifactRows(scope, parentId, at, id);
            default:
                return this.refuse(`list ${id.surface}`);
        }
    }

    private codeRows(scope: ConnectionScope, parentId: string, at: string,
                     id: GitHubId): Observable<ExplorerItem[]> {
        if (!id.ref) {
            return this.code.branches(scope.connectionId, scope.rootId).pipe(map(branches =>
                branches.map(b => folderRow(parentId, at, refFolderId('code', b.name), b.name,
                    { rank: b.isDefault ? 0 : undefined }))));
        }
        return this.code.entries(scope.connectionId, scope.rootId, id.ref, id.path ?? '').pipe(
            map(entries => entries
                .map(entry => fileOrFolderRow(parentId, at, entry))
                .sort((a, b) => compareEntries('name', a, b, 1))));
    }

    // Both are keyed by id rather than by name: a draft release can have a blank tag, and
    // two drafts can share one, either of which would make a folder that opens onto the
    // wrong place. An id also lets one folder be read on its own, below.
    private releaseRows(scope: ConnectionScope, parentId: string, at: string,
                        id: GitHubId): Observable<ExplorerItem[]> {
        if (!id.ref) {
            return this.releases.releases(scope.connectionId, scope.rootId).pipe(map(list =>
                list.map((r, i) => folderRow(parentId, at, refFolderId('releases', String(r.id)),
                    r.label, { lastModified: r.publishedAt, rank: i }))));
        }
        return this.releases.release(scope.connectionId, scope.rootId, Number(id.ref)).pipe(
            map(release => release.assets.map(a => fileRow(
                parentId, at, childId(parentId, a.name, false), a.name, a.name, a.size, a.updatedAt))));
    }

    private artifactRows(scope: ConnectionScope, parentId: string, at: string,
                         id: GitHubId): Observable<ExplorerItem[]> {
        if (!id.ref) {
            return this.artifacts.runs(scope.connectionId, scope.rootId).pipe(map(runs =>
                runs.map((r, i) => folderRow(parentId, at, refFolderId('artifacts', String(r.id)),
                    r.label, { lastModified: r.createdAt, rank: i }))));
        }
        return this.oneRun(scope, Number(id.ref)).pipe(map(list => list.map(a => fileRow(
            parentId, at, childId(parentId, a.name, false), a.name,
            // GitHub deletes an artifact after ninety days, and a row that looks live but
            // cannot be fetched is worse than one that says it has gone.
            a.expired ? `${a.name} (expired)` : a.name, a.size, a.createdAt))));
    }

    // The artifacts GitHub left unattached to a run have no run to ask about, so they come
    // back out of the listing that gathered them.
    private oneRun(scope: ConnectionScope, runId: number): Observable<GitHubArtifact[]> {
        return runId === UNATTRIBUTED_RUN
            ? this.artifacts.runs(scope.connectionId, scope.rootId).pipe(
                map(runs => runs.find(r => r.id === runId)?.artifacts ?? []))
            : this.artifacts.artifactsOf(scope.connectionId, scope.rootId, runId);
    }

    createFolder(_scope: ConnectionScope, _parentId: string, _name: string): Observable<S3Object> {
        return this.refuse('createFolder');
    }

    delete(_scope: ConnectionScope, _id: string): Observable<unknown> {
        return this.refuse('delete');
    }

    deletePrefix(_scope: ConnectionScope, _id: string): Observable<unknown> {
        return this.refuse('deletePrefix');
    }

    copy(_scope: ConnectionScope, _sourceObject: S3Object, _destinationRootId: string,
         _destinationId: string, _deleteAfterCopy: boolean,
         _destinationScope?: ConnectionScope): Observable<FileCopiedMoved> {
        return this.refuse('copy');
    }

    upload(_scope: ConnectionScope, _file: UploadingFile): Observable<UploadOutcome> {
        return this.refuse('upload');
    }

    /** Nothing to release: no operation holds a per-batch resource here yet. */
    releaseBatch(_batchId: string): void {
    }

    releaseAll(): void {
    }

    downloadStream(scope: ConnectionScope, id: string): Observable<ReadableStream> {
        const parsed = parseGitHubId(id);
        const name = (parsed?.path ?? '').replace(/\/$/, '');
        if (!parsed?.ref || !name) {
            return this.refuse('copy this, which is a folder rather than a file');
        }
        switch (parsed.surface) {
            case 'code':
                return this.codeBytes(scope, parsed.ref, parsed.path).pipe(
                    map(blob => new Response(blob).body),
                    // The download path only: the preview and the text view read a whole
                    // file into memory, which an LFS file must not be given to.
                    catchError(e => e instanceof LfsPointerFile
                        ? this.lfsStream(scope, e, name)
                        : throwError(() => e)));
            case 'releases':
                return this.assetStream(scope, Number(parsed.ref), name);
            case 'artifacts':
                return this.artifactStream(scope, Number(parsed.ref), name);
            default:
                return this.refuse(`copy '${name}'`);
        }
    }

    /** Addressed by the asset's own id, which the listing carries and the name is not. */
    private assetStream(scope: ConnectionScope, releaseId: number, name: string): Observable<ReadableStream> {
        return this.releases.release(scope.connectionId, scope.rootId, releaseId).pipe(
            switchMap(release => {
                const asset = release.assets.find(a => a.name === name);
                return asset
                    ? this.fromContentHost(() => this.api.redirected(scope.connectionId,
                        `/repos/${scope.rootId}/releases/assets/${asset.id}`, ASSET_BYTES))
                    : this.gone<ReadableStream>(name);
            }));
    }

    private artifactStream(scope: ConnectionScope, runId: number, name: string): Observable<ReadableStream> {
        return this.oneRun(scope, runId).pipe(
            switchMap(list => {
                const artifact = list.find(a => a.name === name);
                if (!artifact) {
                    return this.gone<ReadableStream>(name);
                }
                // Refused here rather than at the fetch: GitHub deletes an artifact's
                // contents when it expires, so there is nothing left to ask for.
                if (artifact.expired) {
                    return throwError(() => new Error(
                        `'${name}' has expired. GitHub keeps an artifact's contents for a`
                        + ' limited time and then deletes them, so it can no longer be copied.'));
                }
                // Not the octet-stream an asset takes: this endpoint refuses that with a
                // 415 and redirects on the ordinary API accept instead.
                // No host grant here: Actions artifacts redirect to Azure blob storage,
                // which answers cross-origin reads, where release assets do not.
                return this.api.redirected(scope.connectionId,
                    `/repos/${scope.rootId}/actions/artifacts/${artifact.id}/zip`, ARTIFACT_ZIP);
            }));
    }

    /**
     * A release asset's bytes and an LFS object's both come from a GitHub host that answers
     * no cross-origin read, so it has to be granted before the request — a redirect is
     * followed transparently, and there is no moment after it to ask.
     */
    private fromContentHost<T>(read: () => Observable<T>): Observable<T> {
        return from(this.origins.ensureOrigins(CONTENT_LABEL, CONTENT_ORIGINS, CONTENT_REASON)).pipe(
            switchMap(granted => granted
                ? read()
                : throwError(() => new HostGrantDeniedError(CONTENT_LABEL))));
    }

    /** The repository holds only a pointer; the bytes come from a link GitHub signs. */
    private lfsStream(scope: ConnectionScope, pointer: LfsPointerFile,
                      name: string): Observable<ReadableStream> {
        return this.fromContentHost(() => this.lfs
            .downloadHref(scope.connectionId, scope.rootId, pointer, name)
            .pipe(switchMap(href => this.api.signedStream(href))));
    }

    private gone<T>(name: string): Observable<T> {
        return throwError(() => new Error(
            `'${name}' is no longer in the repository. It may have been deleted since this`
            + ' folder was listed.'));
    }

    /** A src attribute cannot carry the token the raw endpoint needs, so the bytes come
     *  over as a blob. The viewer revokes the URL when its own dialog closes. */
    mediaUrl(scope: ConnectionScope, id: string): Observable<{ presignedLink: string }> {
        return this.inCode(id, (ref, path) =>
            this.codeBytes(scope, ref, path).pipe(
                map(bytes => ({ presignedLink: URL.createObjectURL(bytes) }))));
    }

    /**
     * Paths resolve inside the file's branch, as on GitHub: `/docs/a.png` is `code/<ref>/docs/a.png`.
     * Only files under `code/` have one; release assets and artifacts do not.
     */
    relativeRoot(_scope: ConnectionScope, fileId: string): string | undefined {
        const id = parseGitHubId(fileId);
        return id?.surface === 'code' && id.ref !== undefined ? refFolderId('code', id.ref) : undefined;
    }

    /**
     * Through the text path, not `bytes`: it turns an LFS pointer into a note the editor shows
     * instead of a failure. That text was decoded as UTF-8, so a file in another encoding shows
     * replacement characters, and the result says so (`reencoded`): a comparison reads the
     * download for the stored bytes. Nothing is saved from it, because a GitHub connection never
     * saves. No version either, for the same reason: a writable connector would send the blob SHA.
     */
    readFile(scope: ConnectionScope, id: string): Observable<StoredFile> {
        return this.inCode(id, (ref, path) => this.code.text(scope.connectionId, scope.rootId, ref, path).pipe(
            map(text => ({ bytes: new TextEncoder().encode(text), reencoded: true as const }))));
    }

    writeFile(_scope: ConnectionScope, _id: string, _body: Blob, _ext: string): Observable<WrittenFile> {
        return this.refuse('writeFile');
    }

    getProperties(scope: ConnectionScope, id: string): Observable<ObjectMetadata> {
        const parsed = parseGitHubId(id);
        if (!parsed?.ref || !parsed.path) {
            return this.refuse('getProperties');
        }
        const { connectionId, rootId } = scope;
        const name = parsed.path;
        switch (parsed.surface) {
            case 'code':
                return this.code.entry(connectionId, rootId, parsed.ref, name).pipe(
                    switchMap(entry => entry
                        ? this.lfsPointerOf(scope, entry).pipe(
                            map(lfs => codeProperties(entry, parsed.ref, lfs)))
                        : this.refuse<ObjectMetadata>(`describe '${name}'`)));
            case 'releases':
                return this.releases.release(connectionId, rootId, Number(parsed.ref)).pipe(
                    switchMap(release => this.found(release.assets.find(a => a.name === name), name)
                        .pipe(map(assetProperties))));
            case 'artifacts':
                return this.oneRun(scope, Number(parsed.ref)).pipe(
                    switchMap(list => this.found(list.find(a => a.name === name), name)
                        .pipe(map(artifactProperties))));
            default:
                return this.refuse(`describe ${parsed.surface}`);
        }
    }

    /** The pointer a file turns out to be, so its real size can be shown. */
    private lfsPointerOf(scope: ConnectionScope, entry: GitHubEntry): Observable<LfsPointer | null> {
        // Only a blob small enough to be a pointer is read, so an ordinary file of any
        // size costs nothing here.
        if (!entry.sha || entry.size === undefined || entry.size > LFS_MAX_BYTES) {
            return of(null);
        }
        return this.api.lfsPointerAt(scope.connectionId, scope.rootId, entry.sha).pipe(
            // A refused sign-in is a change to the connection and has to surface; anything
            // else cost only this refinement, and the dialog is worth more than it.
            catchError(e => e instanceof GitHubNotSignedIn ? throwError(() => e) : of(null)));
    }

    setProperties(_scope: ConnectionScope, _id: string,
                  _properties: ObjectMetadata): Observable<ObjectMetadata> {
        return this.refuse('setProperties');
    }

    share(_scope: ConnectionScope, _id: string, _duration: number): Observable<{ presignedLink: string }> {
        return this.refuse('share');
    }

    shareBatch(_scope: ConnectionScope, _ids: string[], _duration: number): Observable<BatchPresignResult> {
        return this.refuse('shareBatch');
    }

    listUnfinishedUploads(_scope: ConnectionScope): Observable<UnfinishedUpload[]> {
        return this.refuse('listUnfinishedUploads');
    }

    measureUnfinishedUpload(_scope: ConnectionScope, _key: string, _uploadId: string): Observable<UnfinishedUploadParts> {
        return this.refuse('measureUnfinishedUpload');
    }

    abortMultipartUpload(_scope: ConnectionScope, _key: string, _uploadId: string): Observable<void> {
        return this.refuse('abortMultipartUpload');
    }

    checkExposure(_scope: ConnectionScope): Observable<BucketExposure> {
        return this.refuse('checkExposure');
    }

    measureBucketChunk(_scope: ConnectionScope, _resumeFrom?: string): Observable<BucketSizeChunk> {
        return this.refuse('measureBucketChunk');
    }

    readBucketMetrics(_scope: ConnectionScope): Observable<BucketMetrics> {
        return this.refuse('readBucketMetrics');
    }
}

function fileOrFolderRow(parentId: string, at: string, entry: GitHubEntry): ExplorerItem {
    const id = childId(parentId, entry.name, entry.isFolder);
    return entry.isFolder
        ? folderRow(parentId, at, id, entry.name)
        : fileRow(parentId, at, id, entry.name, entry.name, entry.size);
}

// `label` is what the user reads and `name` is the real one, so a row can say something
// the id must not carry — that an artifact has gone — without that note reaching the type
// column, which reads the extension off the end of whatever it is given.
/** One page and no more: GitHub answers a whole subtree in a single read. */
function page(files: S3Object[]): ListPage {
    return { files };
}

function object(scope: ConnectionScope, key: string, size?: number, lastModified?: string): S3Object {
    return { bucket: scope.rootId, key, size: size ?? 0, lastModified, permission: READ_ONLY };
}

function fileRow(parentId: string, at: string, id: string, name: string, label: string,
                 size?: number, lastModified?: string): ExplorerItem {
    return {
        id, parentId, name: label, displayPath: join(at, label), isFolder: false,
        extension: getFileExtension(name), size, lastModified, permission: READ_ONLY,
    };
}

function folderRow(parentId: string, at: string, id: string, label: string,
                   extra: { lastModified?: string, rank?: number, displayPath?: string } = {}): ExplorerItem {
    return {
        id, parentId, name: label, displayPath: extra.displayPath ?? join(at, label),
        isFolder: true, extension: '', lastModified: extra.lastModified, rank: extra.rank,
        permission: READ_ONLY,
    };
}

function join(at: string, label: string): string {
    return at ? `${at}/${label}` : label;
}

/** What the user reads. The ref is encoded in the id and must not be shown that way. */
function displayOf(id: string): string {
    const parsed = parseGitHubId(id);
    return parsed
        ? [parsed.surface, parsed.ref, parsed.path].filter(Boolean).join('/').replace(/\/$/, '')
        : id;
}
