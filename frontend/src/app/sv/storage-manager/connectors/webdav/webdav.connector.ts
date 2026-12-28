import { Injectable, NgZone } from '@angular/core';
import mime from 'mime';
import {
    catchError, concatMap, defer, finalize, firstValueFrom, from, map, MonoTypeOperatorFunction, Observable,
    of, reduce, switchMap, tap, throwError,
} from 'rxjs';
import type { FileStat, WebDAVClient } from 'webdav';
import { Connector, FolderListing, ListOptions } from '../connector';
import { ConnectorCapabilities, ItemCapabilities } from '../capabilities';
import { ConnectionScope, toAbsoluteKey, toRelativeKey } from '../../common/connection-scope';
import { ExplorerItem, parentOf } from '../../common/explorer-item';
import { S3Object } from '../../service/dto/s3-object';
import { ListPage } from '../../service/dto/list-page';
import { ObjectMetadata } from '../../service/dto/ObjectMetadata';
import { BatchPresignResult } from '../../service/dto/BatchPresignResult';
import { FileCopiedMoved } from '../../file-actions/file-copy-move/FileCopiedMoved';
import { UploadingFile } from '../../service/dto/uploading-file';
import { UploadProgressEvent } from '../../file-actions/file-upload/file-upload-processor/UploadProgressData';
import { reportReadings, UploadOutcome, UploadProgress } from '../upload-progress';
import { folderOnlyFor } from '../folder-only';
import { BytesMoved } from '../../service/bytes-moved';
import { UnsupportedByConnector } from '../../service/dto/unsupported-by-connector';
import { NameTakenError } from '../../service/dto/name-taken';
import { UnfinishedUpload, UnfinishedUploadParts } from '../../service/dto/unfinished-upload';
import { BucketExposure } from '../../service/dto/bucket-exposure';
import { BucketSizeChunk, BucketMetrics } from '../../service/dto/bucket-size';
import { WebDavClientService } from './webdav-client.service';
import { webDavHost } from './webdav-origins';
import { createdFolderRow, markerFor, toS3Objects, writtenFileRow }
    from './webdav-rows';
import { MAX_COLLECTIONS, WalkResumePoints } from '../../common/walk-resume-points';
import { asFolderKey } from '../../common/folder-key';
import { folderChain } from '../folder-chain';
import { WebDavWalkTooLarge } from './webdav-walk';
import { refusedMembers } from './webdav-multistatus';
import { StoredFile, strongEtag, writeConflictOn412, WrittenFile } from '../../service/dto/stored-file';
import { mapListing } from '../../component/file-explorer/explorer-mappers';
import { userFacing } from '../../../../service/user-facing-error';
import { outsideZone, outsideZoneToSubscriber } from '../../../../utils/zone';
import { readOnlyProperties } from '../properties-pairs';
import { LocationAddresses } from '../location-addresses';
import { webDavLocationAddresses } from './webdav-location-addresses';
import { normaliseBaseUrl } from './webdav-connection.service';

/** Enough for a deep drop; past it the oldest entry costs one extra MKCOL, not an error. */
const MAX_KNOWN_COLLECTIONS = 5000;

/**
 * How many small files the queue uploads at once on one WebDAV connection.
 *
 * Each is one PUT, preceded by a MKCOL per new folder that every file of that folder shares
 * (`collection`). With the one large file that may run beside them (WEBDAV_LARGE_FILE_BYTES)
 * that is at most 4 of the browser's 6 connections per host, leaving room for the listings
 * and previews the same server is asked for meanwhile, and it stays gentle on the small
 * servers (a NAS, a Nextcloud on one box) WebDAV usually is.
 */
const WEBDAV_UPLOAD_CONCURRENCY = 3;

/**
 * Above this, files upload one at a time (`uploadConcurrency`), in a lane of their own that
 * runs beside the small files'. A WebDAV PUT reports no progress, so three large files would
 * sit at 0% together, split the uplink three ways and hold the connections for minutes; one
 * at a time, each finishes in turn. 32 MiB is a few seconds on an ordinary uplink, where the
 * round trip no longer dominates.
 */
export const WEBDAV_LARGE_FILE_BYTES = 32 * 1024 * 1024;

/** The status a failed request carries, from `davError` or the library. */
function statusOf(error: unknown): number | undefined {
    return (error as { status?: number })?.status;
}

/**
 * The collections `key` sits under, shallowest first, the scope root excluded.
 *
 * 'photos/sub/b.jpg' → ['photos/', 'photos/sub/']; 'a.txt' → [].
 */
function ancestorCollections(key: string): string[] {
    const segments = (key ?? '').replace(/\/+$/, '').split('/');
    segments.pop();
    return segments.map((_, i) => segments.slice(0, i + 1).join('/') + '/');
}

const WEBDAV_CAPABILITIES: ConnectorCapabilities = Object.freeze({
    // `copy` covers copying INTO this connector as well as out of it, which is why it was
    // false while the writes were landing: FileCopyMoveService routes any same-connector
    // pair to connector.copy(), and a copy within one connection is the most ordinary copy
    // there is. ConnectorCapabilities means "what this connector can EVER do", so `true`
    // beside a refusal would have been a lie.
    //
    // `trash` has no WebDAV equivalent, `export` and `addRoot` are S3 and Drive ideas, and
    // `share: 'none'` because there are no presigned links: mediaUrl hands out a blob: URL
    // built from bytes this app fetched, which nobody else can open.
    view: true, properties: true, download: true,
    editText: true, copy: true, move: true, delete: true, rename: true,
    trash: false, export: false, addRoot: false, restore: false,
    history: false,
    share: 'none', search: 'client-walk',
    // The one that gates the whole write surface: BucketSelectorComponent.ceiling() floors
    // a non-writing connector's scope to 'NONE', which canWrite reads as no Upload button,
    // no New folder, no drop target, no Delete and no Edit anywhere on the connection.
    write: true,
    // PROPPATCH could, but nothing here sends one: Properties only describes a file.
    editProperties: false,
    emptyFoldersVanish: false,
    stopFolderDelete: false,
});

@Injectable({ providedIn: 'root' })
export class WebDavConnector implements Connector {

    /**
     * The only state this connector holds, and it is per WALK rather than per connection:
     * the remaining work of a scan that was paused, waiting to be resumed. Bounded and
     * self-evicting — see WalkResumePoints.
     */
    private readonly resumePoints = new WalkResumePoints();

    /** Collections known to exist, keyed by connection. See ensureCollections. */
    private readonly known = new Set<string>();

    /**
     * MKCOLs on their way, keyed like `known`, each resolving to whether the folder is there
     * afterwards. See `collection`. Holds no more than the folders in flight.
     */
    private readonly creating = new Map<string, Promise<boolean>>();

    constructor(private clients: WebDavClientService, private zone: NgZone) {
    }

    /**
     * The Angular-zone boundary for one object's worth of work.
     *
     * Not about byte pumps — it is about RUNS. A fetch crosses several turns of the event
     * loop (the request settles, the headers land, the body is read), and inside the zone
     * every one of those turns is a change detection pass. The S3 side measured 23 passes
     * per object and 6924 for a copy of 300, with the tab not answering; a folder copy or
     * a bucket-search walk here has exactly that shape, one request per object or per
     * collection. `outsideZone` subscribes out there and brings the result, the error and
     * the completion back in, so callers are unaffected.
     *
     * It goes on the PUBLIC operation, once. The private helpers stay unwrapped, because a
     * wrapped source delivers INSIDE the zone — composing two of them would drag the
     * second half of a chain back in, which is the trap `docs/design-notes/transfers.md` records for
     * `uploadParts` and `copyAcross`. The upload and copy, which the queues call from outside
     * the zone, use `outsideZoneToSubscriber` instead and answer the caller where it asked.
     */
    private perObject<T>(): MonoTypeOperatorFunction<T> {
        return outsideZone(this.zone);
    }

    capabilities(): ConnectorCapabilities {
        return WEBDAV_CAPABILITIES;
    }

    itemCapabilities(_item: ExplorerItem): ItemCapabilities {
        return {};
    }

    /**
     * One root: the connection's base collection. There is no bucket list to offer.
     *
     * Named after the server rather than '/' because this string is what the breadcrumb
     * puts first — where S3 shows the bucket — and a lone slash names nothing. The host
     * is the part a user recognises; the base path is not, since Nextcloud's own is
     * `/remote.php/dav/files/<user>/`, whose last segment is the user name.
     *
     * The connector never consults rootId to address anything — paths run off rootPrefix
     * — but it is NOT free-form: sameStorage compares it, and ExplorerPanesService drops
     * a pane's folder when it changes. So this must never answer with a different value
     * for the same connection. There is deliberately no fallback for a record that
     * cannot be read: emitting '/' on a transient failure would read as a different
     * storage and silently discard the folder the user was in, then discard it again
     * when the next load succeeded. A failed listing is visible and recoverable; a
     * silently reset workspace is neither.
     */
    listRoots(connectionId: string): Observable<string[]> {
        return from(this.clients.connection(connectionId)).pipe(
            map(connection => [webDavHost(connection.baseUrl) || '/']));
    }

    /**
     * Emits ONCE. The synthesised marker row goes FIRST: mapListing lifts it into
     * folderPermission, which both views stamp the listed folder from — the only thing
     * between a read-only connector and an enabled Upload button at the connection root.
     */
    list(scope: ConnectionScope, parentId: string, _opts?: ListOptions): Observable<S3Object[]> {
        return this.rows(scope, parentId).pipe(
            map(rows => [markerFor(scope, parentId), ...rows]));
    }

    listItems(scope: ConnectionScope, parentId: string,
              opts?: ListOptions): Observable<FolderListing> {
        // mapListing applies its own withSlash(), so it wants the SLASH-FREE RELATIVE
        // prefix. Passing 'docs/' yields a base of 'docs//' and every name comes back
        // truncated by one character. Mirrors s3.connector.ts:63.
        const base = toRelativeKey(scope, parentId).replace(/\/$/, '');
        return this.list(scope, parentId).pipe(
            map(rows => mapListing(base, rows, scope)),
            map(listing => ({
                // isFolder, not key syntax: the marker is already gone (mapListing lifts
                // it), and this mirrors github.connector.ts:137.
                rows: opts?.foldersOnly ? listing.rows.filter(r => r.isFolder) : listing.rows,
                // Derived from the marker, not overridden. An override would pass the guard
                // test even when the marker is missing — which is how an earlier version of
                // this design shipped a seam that did nothing — and it would hide a missing
                // marker from list(), which bucket search and the row stamps still go through.
                folderPermission: listing.folderPermission,
            })));
    }

    /**
     * One depth-0 PROPFIND (the library's `stat`), mapped as the parent's listing maps the same
     * entry, so its stamp is the listing's. A 404 is nothing there, as is a file asked for with a
     * trailing slash (`folderOnlyFor`).
     */
    item(scope: ConnectionScope, id: string): Observable<ExplorerItem | undefined> {
        const bare = id.replace(/\/$/, '');
        if (!bare) { return of(undefined); }
        const parentId = parentOf(bare);
        const base = toRelativeKey(scope, parentId).replace(/\/$/, '');
        return this.call(scope, client => client.stat(this.path(bare))).pipe(
            map(stat => mapListing(base, toS3Objects([stat as FileStat], scope, parentId), scope).rows[0]),
            folderOnlyFor(id),
            catchError(error => statusOf(error) === 404 ? of(undefined) : throwError(() => error)),
            this.perObject());
    }

    /** The URL under the connection's own base URL, which the breadcrumb does not show: it
     *  names the root by its host. Nothing to copy if the record cannot be read. */
    locationAddresses(scope: ConnectionScope, folderId: string): Observable<LocationAddresses | undefined> {
        return from(this.clients.connection(scope.connectionId)).pipe(
            map(connection => webDavLocationAddresses(normaliseBaseUrl(connection.baseUrl), folderId)),
            catchError(() => of(undefined)));
    }

    /** Ids encode the hierarchy, so this answers without a request. The chain starts at the
     *  scope ROOT id, which is what the folder tree holds and matches on. */
    ancestors(scope: ConnectionScope, folderId: string): Observable<ExplorerItem[]> {
        return folderChain(scope, folderId);
    }

    /**
     * A RECURSIVE walk, not one level. Depth 1 answers for one collection, and this
     * contract's consumers — folder copy/move and bucket search — need the whole subtree.
     * One level would copy a folder's immediate children and, on a move, delete the rest.
     *
     * Self-draining: one subscription emits page 1..N then completes, so `take(1)`
     * truncates and `switchMap` cancels a page mid-flight. One page per collection.
     *
     * `nextContinuationToken` names this WALK, not a position in it — the same id on every
     * page, absent on the last. `startToken` RESUMES an abandoned scan; it is not a cursor
     * for "the next page". See WalkResumePoints for why the id is not the queue itself.
     */
    listPaged(scope: ConnectionScope, parentId: string,
              startToken?: string): Observable<ListPage> {
        return new Observable<ListPage>(subscriber => {
            let cancelled = false;
            // Throws on an id nothing holds, inside the Observable constructor, which RxJS
            // delivers as an error notification — the same shape the decoded token had.
            const point = startToken
                ? this.resumePoints.take(startToken)
                : { queue: [parentId ?? ''], visited: new Set<string>() };
            const { queue, visited } = point;
            // One id for the whole walk, registered against the array and the set the loop
            // mutates — both, because a resume that kept only the queue re-walks every
            // collection reachable by two routes and restarts the MAX_COLLECTIONS count.
            const token = this.resumePoints.open(point);
            // Guards a key reachable by two routes — a bind mount or a server that
            // reports the same collection under two parents — so it is walked once.
            //
            // It does NOT guard unbounded descent: a symlink at /a pointing at / makes the
            // server report /a/a/, /a/a/a/, ... each a DISTINCT key that no set catches.
            // MAX_COLLECTIONS is what stops that, and it doubles as the memory bound on a
            // genuinely enormous server.
            const walk = async () => {
                // Once per subscription, not once per collection: inside the loop this is a
                // grant check, a credential read and a client construction per PROPFIND.
                const client = await this.clients.forConnection(scope.connectionId);
                while (queue.length && !cancelled) {
                    const current = queue.shift()!;
                    if (visited.has(current)) continue;
                    if (visited.size >= MAX_COLLECTIONS) {
                        throw new WebDavWalkTooLarge(MAX_COLLECTIONS);
                    }
                    visited.add(current);
                    // Un-visiting matters now that `visited` travels with the resume: this
                    // collection was marked before its request went out and that request
                    // never came back, so a resumed walk would shift it off the queue,
                    // find it already visited and skip it — the same lost subtree the
                    // unshift exists to prevent, arriving by the other door. Caught by the
                    // in-flight-pause spec the moment the set started being carried over.
                    const restore = () => {
                        queue.unshift(current);
                        visited.delete(current);
                    };
                    let stats: unknown;
                    try {
                        stats = await client.getDirectoryContents(this.path(current));
                    } catch (error) {
                        // A request that FAILS after the pause has the same hole as one that
                        // succeeds: `current` was shifted off before it went out, so leaving
                        // it off drops this collection and its whole subtree from the resume
                        // — silently, in a scan that then reports success. The socket closing
                        // on the navigation that caused the pause is the ordinary way here.
                        if (cancelled) {
                            restore();
                            return;
                        }
                        throw error;
                    }
                    // Put it back before giving up, for the same reason.
                    if (cancelled) {
                        restore();
                        return;
                    }
                    // toS3Objects, NOT list(): list() prepends a marker keyed at `current`,
                    // which would be re-queued as its own child forever, and at the scope
                    // root would land in `files` as a nameless row.
                    const rows = toS3Objects(stats as FileStat[], scope, current);
                    // Depth-first, so a subtree finishes before the next sibling starts and
                    // a resumed scan re-walks as little as possible.
                    queue.unshift(...rows.filter(r => r.key.endsWith('/')).map(r => r.key));
                    subscriber.next({
                        files: rows.filter(r => !r.key.endsWith('/')),
                        // Absent on the last page, which is what "no more" means to
                        // BucketSearchService and what gates its scan-cost prompt.
                        //
                        // `some(unvisited)`, not `length`: a queue can hold nothing but
                        // collections already walked from another branch, which the loop
                        // drops without emitting. Counting those advertises more to come on
                        // a stream that completes immediately afterwards — so the user is
                        // offered "keep scanning?" for a scan that has finished.
                        nextContinuationToken:
                            queue.some(key => !visited.has(key)) ? token : undefined,
                    });
                }
                if (!cancelled) {
                    this.resumePoints.close(token);
                    subscriber.complete();
                }
            };
            walk().catch(error => {
                if (!cancelled) {
                    this.resumePoints.close(token);
                    subscriber.error(error);
                }
            });
            // Stops the NEXT request, not the one in flight — the library takes no
            // AbortSignal on a listing. Not an abort; do not read it as one.
            //
            // Deliberately does NOT close the resume point: an unsubscribe is how a scan is
            // paused, and that queue is what resuming it picks up. It does mark it stopped,
            // so it stops being protected from eviction — otherwise every cancelled scan
            // pins one of the four slots forever.
            return () => {
                cancelled = true;
                this.resumePoints.pause(token);
            };
        // Per PAGE rather than per request: the walk is one PROPFIND and one XML parse per
        // collection, so a search over a large share is the same run of per-object work a
        // folder copy is. Outside, each page costs one re-entry instead of one pass per
        // turn of every request.
        }).pipe(this.perObject());
    }

    downloadStream(scope: ConnectionScope, id: string): Observable<ReadableStream> {
        // A true stream, not a buffered ArrayBuffer wrapped in a Response.
        return this.bytes(scope, id).pipe(map(response => response.body));
    }

    /**
     * A blob URL, as GitHubConnector does. Every WebDAV request needs an Authorization
     * header, so no plain URL a <video> could load would authenticate. The whole file
     * buffers and there is no range seeking — a known limitation, recorded in spec § 3.
     */
    mediaUrl(scope: ConnectionScope, id: string): Observable<{ presignedLink: string }> {
        return this.bytes(scope, id).pipe(
            switchMap(response => from(response.blob())),
            map(blob => ({ presignedLink: URL.createObjectURL(blob) })));
    }

    /** Ids are paths under the connection's root folder. */
    relativeRoot(scope: ConnectionScope): string {
        return toAbsoluteKey(scope, '');
    }

    /** The ETag is there only when the server sends it and lists it in
     *  Access-Control-Expose-Headers; without it a save goes unconditional. */
    readFile(scope: ConnectionScope, id: string): Observable<StoredFile> {
        // Revalidated, never a cached copy: a stale body and ETag after a conflict's Reload would
        // only be refused again on the next save.
        return defer(() => from(this.clients.fetchBytes(scope.connectionId, this.path(id), { cache: 'no-cache' }))).pipe(switchMap(response => from(response.arrayBuffer()).pipe(
            map(buffer => ({
                bytes: new Uint8Array(buffer),
                etag: strongEtag(response.headers.get('ETag')),
            })))));
    }

    /** WebDAV exposes nothing a user can set through PROPPATCH here, so the second list
     *  is always empty — the same shape GitHub's properties take. */
    getProperties(scope: ConnectionScope, id: string): Observable<ObjectMetadata> {
        return this.call(scope, client => client.stat(this.path(id))).pipe(
            map(stat => toProperties(stat as FileStat)));
    }

    /**
     * MKCOL creates ONE collection and answers 409 if its parent is missing — unlike S3,
     * where a key with slashes in it brings its own folders into being.
     *
     * So this sends exactly one MKCOL, and that is enough because the parent exists: the
     * create-folder dialog, the only caller, passes the folder it was opened on and a name
     * it has refused if it holds a `/`. Nothing is created above `parentId`.
     *
     * `asFolderKey` on the parent, not only on the result: `docs` + `plans` would otherwise
     * concatenate to `docsplans/` — a sibling with a mashed-together name, silently.
     * `deletePrefix` already tolerates both spellings; this does too.
     */
    createFolder(scope: ConnectionScope, parentId: string, name: string): Observable<S3Object> {
        const key = asFolderKey(asFolderKey(parentId) + name);
        return this.write(scope, key, { method: 'MKCOL' }, 'create that folder').pipe(
            // So an upload into the folder just made sends no MKCOL of its own.
            tap(() => this.remember(scope, key)),
            map(() => createdFolderRow(scope, key)),
            this.perObject());
    }

    delete(scope: ConnectionScope, id: string): Observable<unknown> {
        // Per object: deleting a selection is one of these each.
        return this.write(scope, id, { method: 'DELETE' }, 'delete that file')
            .pipe(this.perObject());
    }

    /**
     * ONE request, not a walk: DELETE on a collection is recursive by RFC 4918 § 9.6.1.
     * So this emits exactly once, which is what its caller needs — the toast fires from
     * `next:`, and a draining implementation would fire it per object.
     */
    deletePrefix(scope: ConnectionScope, id: string): Observable<unknown> {
        // Forgotten whatever the answer, as rename does: after a 207 some of it is gone, and
        // a folder remembered but not there fails every file written into it with 409.
        return this.write(scope, asFolderKey(id), { method: 'DELETE' }, 'delete that folder')
            .pipe(finalize(() => this.forgetCollections(scope, asFolderKey(id))), this.perObject());
    }

    rename(scope: ConnectionScope, id: string, newName: string): Observable<unknown> {
        const folder = id.endsWith('/');
        const destination = folder ? asFolderKey(parentOf(id) + newName) : parentOf(id) + newName;
        return defer(() => from(this.clients.urlFor(scope.connectionId, this.path(destination)))).pipe(
            switchMap(url => this.write(scope, id, {
                method: 'MOVE',
                headers: { Destination: url, Overwrite: 'F' },
            }, folder ? 'rename that folder' : 'rename that file')),
            catchError(error => throwError(() =>
                statusOf(error) === 412 ? new NameTakenError(newName) : error)),
            finalize(() => {
                if (folder) {
                    this.forgetCollections(scope, id);
                }
            }),
            this.perObject());
    }

    /**
     * PUT of the whole file, which is what a WebDAV save is: there is no partial write. With
     * `ifMatch` it is conditional (RFC 4918 § 10.4 / RFC 9110 § 13.1.1): a server answers 412
     * when the file changed since it was read, and that reaches the editor as WriteConflict.
     *
     * The Content-Type is derived from the extension the editor already knows rather than
     * left to the server to guess, because a server that guesses wrong makes the file
     * download as an attachment afterwards. Same call `saveObject` makes for S3.
     */
    writeFile(scope: ConnectionScope, id: string, body: Blob, ext: string,
              ifMatch?: string): Observable<WrittenFile> {
        const typed = new Blob([body], { type: mime.getType(ext) ?? 'text/plain' });
        return this.write(scope, id, {
            method: 'PUT', body: typed, ...(ifMatch ? { headers: { 'If-Match': ifMatch } } : {}),
        }, 'save that file').pipe(
            map(response => ({
                ...writtenFileRow(scope, id, typed.size),
                etag: strongEtag(response.headers.get('ETag')),
            })),
            writeConflictOn412(ifMatch),
            this.perObject());
    }

    setProperties(_scope: ConnectionScope, _id: string,
                  _properties: ObjectMetadata): Observable<ObjectMetadata> {
        return this.refuse('setProperties');
    }

    /**
     * COPY and MOVE where one server owns both ends, bytes through the browser where it
     * does not.
     *
     * The server-side branch is the good one and it is what makes a WebDAV move cheap: a
     * MOVE is a rename the server does in place, where S3 has to copy every byte and then
     * delete. Both verbs take an absolute `Destination` (RFC 4918 § 10.3), which is why
     * the client builds the URL rather than this method pasting one together.
     *
     * `Overwrite: T` matches what the app does everywhere else — S3's PutObject and Copy
     * both replace silently, and the destination key was already decided upstream by
     * createDestinationKey. `F` here would make a copy fail against a name that the same
     * action on an S3 connection would have replaced.
     */
    copy(scope: ConnectionScope, sourceObject: S3Object, _destinationRootId: string,
         destinationId: string, deleteAfterCopy: boolean,
         destinationScope?: ConnectionScope, onProgress?: BytesMoved): Observable<FileCopiedMoved> {
        const destination = destinationScope ?? scope;
        if (destination.connectionId !== scope.connectionId) {
            // Two connections cannot COPY to each other even against one server: the
            // Destination is addressed with the credential of the request that carries it,
            // and the second connection's is a different one. clampCrossConnectionMove has
            // already downgraded a move to a copy here, so there is no source to delete.
            return this.relay(scope, sourceObject, destination, destinationId, onProgress)
                .pipe(outsideZoneToSubscriber(this.zone));
        }
        if (destinationId === sourceObject.key) {
            // § 9.8.5 makes this a 403, and there is nothing to do anyway. FileCopiedMoved
            // carries `skipped` so the caller counts it apart from a transfer.
            return of({ sourceObject, destinationObject: sourceObject, moved: false,
                        skipped: true } as FileCopiedMoved);
        }
        const moving = deleteAfterCopy;
        return defer(() => from(this.clients.urlFor(scope.connectionId, this.path(destinationId))))
            .pipe(
                switchMap(destinationUrl => this.intoCollections(scope, destinationId,
                    () => this.write(scope, sourceObject.key, {
                        method: moving ? 'MOVE' : 'COPY',
                        headers: { Destination: destinationUrl, Overwrite: 'T' },
                    }, moving ? 'move that file' : 'copy that file'))),
                map(() => ({
                    sourceObject,
                    destinationObject: writtenFileRow(scope, destinationId, sourceObject.size),
                    moved: moving,
                })),
                outsideZoneToSubscriber(this.zone));
    }

    /**
     * Two connections that cannot see each other, so the bytes come through the browser.
     *
     * One read and one write, not a ranged pipeline: WebDAV has no partial write to build
     * one out of. The Blob a `Response` hands back is disk-backed by the browser rather
     * than heap, which is what makes this tolerable on a large file — and it is the same
     * shape FileCopyMoveService.relay already uses between two different connectors.
     */
    private relay(source: ConnectionScope, sourceObject: S3Object, destination: ConnectionScope,
                  destinationId: string, onProgress?: BytesMoved): Observable<FileCopiedMoved> {
        return this.bytes(source, sourceObject.key).pipe(
            switchMap(response => from(response.blob())),
            // The one honest reading this transfer has: the bytes are in the browser now.
            tap(blob => onProgress?.(blob.size)),
            switchMap(blob => this.intoCollections(destination, destinationId,
                () => this.write(destination, destinationId,
                                 { method: 'PUT', body: blob }, 'copy that file')).pipe(
                map(() => blob.size))),
            map(size => ({
                sourceObject,
                destinationObject: writtenFileRow(destination, destinationId, size),
                moved: false,
            })));
    }

    /**
     * One PUT, with the picked File as the body: the browser streams it, so no byte of it
     * passes through JavaScript (`docs/design-notes/transfers.md`).
     *
     * Two readings rather than a stream of them, and that is a limit of the transport
     * rather than an omission. `fetch` reports no upload progress at all, and the ways to
     * get it back are both worse here: XMLHttpRequest would have to be handed the
     * Authorization header and re-opens the browser-credential question this connector just
     * closed, and a ReadableStream body would put every byte through JavaScript and needs
     * HTTP/2 plus `duplex: 'half'` that many WebDAV servers do not offer. The panel already
     * copes — `processUploadCompleted` credits the whole file precisely because a small web
     * upload can complete without a single reading — so a row shows 0%, then done.
     *
     * No `relayUploadOutsideZone`, whose throttle is for a PUT that reports many times a
     * second: this one reports once, at the start, to `onProgress` like any connector's.
     *
     * The AbortController is the Stop button. It is wired to teardown rather than to a
     * flag, so unsubscribing actually cancels the request in flight — see
     * upload-cancel-confirm.spec.ts for the S3 side of the same contract.
     */
    upload(scope: ConnectionScope, file: UploadingFile, onProgress?: UploadProgress): Observable<UploadOutcome> {
        // Before the bytes, not after a 409: a dropped folder arrives as keys like
        // `photos/sub/b.jpg`, and PUT does not create what it writes into. Retrying the
        // PUT instead would re-send the whole file to learn what the key already says.
        // Per file, and a batch is many: this is the run the boundary exists for.
        return this.intoCollections(scope, file.key, () => this.putFile(scope, file)).pipe(
            reportReadings(onProgress),
            outsideZoneToSubscriber(this.zone));
    }

    /**
     * Three small files at once, large ones one at a time (see WEBDAV_LARGE_FILE_BYTES).
     * There is no multipart path whose parts add to the count, as there is on S3.
     */
    uploadConcurrency(_scope: ConnectionScope, file: UploadingFile): number {
        return file.fileHandle.file.size > WEBDAV_LARGE_FILE_BYTES ? 1 : WEBDAV_UPLOAD_CONCURRENCY;
    }

    private putFile(scope: ConnectionScope, file: UploadingFile): Observable<UploadProgressEvent> {
        return new Observable<UploadProgressEvent>(subscriber => {
            const controller = new AbortController();
            const body = file.fileHandle.file;
            subscriber.next(
                { status: 'uploading', loaded: 0, total: body.size, uploadingFile: file });
            this.clients.send(scope.connectionId, this.path(file.key),
                              { method: 'PUT', body, signal: controller.signal })
                .then(() => {
                    subscriber.next({ status: 'completed', loaded: body.size,
                                      total: body.size, uploadingFile: file });
                    subscriber.complete();
                })
                .catch(error => subscriber.error(error));
            // Runs on unsubscribe AND after complete/error; aborting a settled request is
            // a no-op, so this needs no guard of its own.
            return () => controller.abort();
        });
    }

    // ── Never served, on any target ─────────────────────────────────────────────────────
    share(_scope: ConnectionScope, _id: string, _duration: number):
        Observable<{ presignedLink: string }> {
        return this.refuse('share');
    }

    shareBatch(_scope: ConnectionScope, _ids: string[], _duration: number):
        Observable<BatchPresignResult> {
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

    /** Nothing here holds a per-batch resource. */
    releaseBatch(_batchId: string): void {
    }

    releaseAll(): void {
        // The panel closing: start the next session of uploads from what the server says.
        this.known.clear();
    }

    /**
     * `write` into `key`, with the collections it needs made first, and once more if the
     * write answers 409 having relied on a folder this connector only remembered.
     *
     * The memo goes stale when a folder is deleted outside this connector (another tab,
     * another client), and every file written into it then fails with 409, the answer
     * RFC 4918 § 9.7.1 gives a PUT into a missing collection. The write is retried once the
     * folders are there again, whichever write made them: the files in flight all get their
     * 409 and only the first one's MKCOL makes the folder. It is not retried when a folder
     * is still not there (a file sits at its path), because a retry re-sends the whole file
     * and could only fail the same way.
     */
    private intoCollections<T>(scope: ConnectionScope, key: string,
                               write: () => Observable<T>): Observable<T> {
        return defer(() => {
            const remembered = ancestorCollections(key)
                .find(collection => this.known.has(this.memoKey(scope, collection)));
            return this.ensureCollections(scope, key).pipe(
                switchMap(() => write()),
                catchError(error => {
                    if (statusOf(error) !== 409 || remembered === undefined) {
                        return throwError(() => error);
                    }
                    // The shallowest remembered folder, and with it everything under it.
                    this.forgetCollections(scope, remembered);
                    return this.ensureCollections(scope, key).pipe(
                        switchMap(ready => ready ? write() : throwError(() => error)));
                }));
        });
    }

    /**
     * Makes the collections `key` needs, parents first, and remembers them. Emits once:
     * whether every one of them is there now.
     *
     * The memo is what keeps this from costing a round trip per file: a dropped folder of
     * 300 files under `photos/sub/` would otherwise re-walk the same two collections 300
     * times. `deletePrefix`, `rename` and `releaseAll` drop what they know to be gone, and
     * `intoCollections` recovers from the rest. A key with no slash in it needs nothing and
     * issues no request, which is the ordinary single-file upload.
     */
    private ensureCollections(scope: ConnectionScope, key: string): Observable<boolean> {
        // concatMap, not mergeMap: MKCOL answers 409 when ITS parent is missing, so the
        // shallowest has to exist before the next one is attempted. Each level is looked
        // up only when its turn comes, because the file ahead may have made it meanwhile.
        return from(ancestorCollections(key)).pipe(
            concatMap(collection => this.collection(scope, collection)),
            reduce((ready, there) => ready && there, true));
    }

    /**
     * One collection: already known, already on its way, or asked for now.
     *
     * Several files upload at once (`uploadConcurrency`), and the copy queue runs several
     * transfers, so the files of one new folder all get here before its MKCOL has answered.
     * Each joins the request in flight (`creating`) instead of sending its own. The race it
     * prevents is not harmless: Apache mod_dav answers the losers of two MKCOLs for one new
     * folder with 403, not 405, which failed their files. A failed MKCOL fails exactly the
     * files waiting on it and is not remembered, so the next file asks again.
     *
     * A Promise rather than a shared Observable, so a cancelled file stops waiting without
     * stopping the request: aborting a MKCOL the server has begun, only to send it again on
     * the next drop, is the same race. Stop still aborts every PUT, where the bytes are.
     */
    private collection(scope: ConnectionScope, collection: string): Observable<boolean> {
        return defer(() => {
            const memo = this.memoKey(scope, collection);
            if (this.known.has(memo)) {
                return of(true);
            }
            let request = this.creating.get(memo);
            if (request === undefined) {
                // `finally` runs before the promise it returns settles, so the entry is gone
                // before any waiter hears the outcome, and nothing can rejoin a finished one.
                request = this.makeCollection(scope, collection)
                    .finally(() => this.creating.delete(memo));
                this.creating.set(memo, request);
            }
            return from(request);
        });
    }

    /**
     * MKCOL, remembering the collection once it is known to be there. Resolves to whether it
     * is there.
     *
     * A refusal is checked with a stat before it counts either way. 405 is what a server
     * answers for MKCOL on an existing collection (RFC 4918 § 9.3.1), but also when a FILE
     * sits at that path: that one is neither remembered nor fatal here, because the write
     * that follows reports it in terms that name the real problem. Any other refusal fails
     * the files waiting unless the stat finds a collection: mod_dav answers 403 to a MKCOL
     * that lost a race, which another tab or client can still start.
     */
    private async makeCollection(scope: ConnectionScope, collection: string): Promise<boolean> {
        try {
            await this.clients.send(scope.connectionId, this.path(collection), { method: 'MKCOL' });
        } catch (error) {
            if (!await this.isCollection(scope, collection)) {
                if (statusOf(error) === 405) {
                    return false;
                }
                throw error;
            }
        }
        this.remember(scope, collection);
        return true;
    }

    private async isCollection(scope: ConnectionScope, collection: string): Promise<boolean> {
        try {
            const stat = await firstValueFrom(this.call(scope, client => client.stat(this.path(collection))));
            return (stat as FileStat)?.type === 'directory';
        } catch {
            return false;
        }
    }

    private memoKey(scope: ConnectionScope, collection: string): string {
        // \0 cannot occur in either half, so no pair of values can collide.
        return `${scope.connectionId}\0${collection}`;
    }

    private remember(scope: ConnectionScope, collection: string): void {
        // Bounded, and oldest out first: a long session browsing a large share must not
        // turn this into an unbounded map of every folder the user has ever written to.
        if (this.known.size >= MAX_KNOWN_COLLECTIONS) {
            this.known.delete(this.known.values().next().value!);
        }
        this.known.add(this.memoKey(scope, collection));
    }

    private forgetCollections(scope: ConnectionScope, folderId: string): void {
        const under = this.memoKey(scope, folderId);
        for (const entry of this.known) {
            if (entry.startsWith(under)) {
                this.known.delete(entry);
            }
        }
    }

    /**
     * One authenticated write, with the 207 the library ignores turned into a failure.
     *
     * A partial failure — some members deleted, some refused — answers 207, and
     * `handleResponseCode` only throws from 400 up, so without this the app reports a
     * clean success over files that are still there. `send` skips the library entirely
     * for the same reason: `deleteFile` discards the response.
     */
    private write(scope: ConnectionScope, id: string, init: RequestInit,
                  attempt: string): Observable<Response> {
        return defer(() => from(this.clients.send(scope.connectionId, this.path(id), init)))
            .pipe(switchMap(response => from(this.assertWholeSuccess(response, attempt))));
    }

    private async assertWholeSuccess(response: Response, attempt: string): Promise<Response> {
        if (response.status !== 207) {
            return response;
        }
        const refused = refusedMembers(await response.clone().text());
        // Null is "the body did not parse", which must not read as "nothing was refused":
        // a 207 is the server saying the outcome was not uniform, so the one thing it
        // rules out is the clean success that an empty list would report.
        if (refused === null) {
            throw userFacing(new Error(
                `The server did not ${attempt} completely, and answered in a form this app `
                + 'could not read. Open the folder again to see what is still there.'));
        }
        if (!refused.length) {
            return response;
        }
        throw userFacing(new Error(
            `The server did not ${attempt} completely: it refused `
            + `${refused.length === 1 ? '1 item' : `${refused.length} items`}. `
            + 'Nothing else was changed for those; check their permissions and try again.'));
    }

    private bytes(scope: ConnectionScope, id: string): Observable<Response> {
        return defer(() => from(this.clients.fetchBytes(scope.connectionId, this.path(id))));
    }

    private rows(scope: ConnectionScope, parentId: string): Observable<S3Object[]> {
        return this.call(scope, client =>
            client.getDirectoryContents(this.path(parentId))).pipe(
            catchError(error => throwError(() => explainListingFailure(error, parentId))),
            map(stats => toS3Objects(stats as FileStat[], scope, parentId)));
    }

    /** A factory, not a live promise: defer re-invokes it if the caller retries. */
    private call<T>(scope: ConnectionScope,
                    op: (client: WebDAVClient) => Promise<T>): Observable<T> {
        return defer(() => from(this.clients.forConnection(scope.connectionId))).pipe(
            switchMap(client => from(op(client))));
    }

    /** Ids are absolute and the library's paths are base-relative — the same thing.
     *  NO toAbsoluteKey: the id already carries the prefix (spec § 2). */
    private path(id: string): string {
        return '/' + (id ?? '');
    }

    private refuse<T>(operation: string): Observable<T> {
        return throwError(() => new UnsupportedByConnector(operation, 'webdav'));
    }
}

/** Absent values are omitted rather than rendered as empty rows. */
function toProperties(stat: FileStat): ObjectMetadata {
    return readOnlyProperties([
        ['Size', stat.size],
        ['Last modified', stat.lastmod],
        ['Content type', stat.mime],
        ['ETag', stat.etag],
    ]);
}

/**
 * Names the one library failure that arrives with nothing to go on.
 *
 * `decodeURIComponent` runs inside a single `.map()` over every response element, so ONE
 * badly-encoded href — a literal `%` a server did not escape, which `mod_dav` emits for a
 * file called `50%.txt` — rejects the whole listing with a bare URIError carrying no status
 * and no response. The folder and every correctly-named file in it become permanently
 * "Could not load this folder.", with nothing pointing at the one file responsible.
 *
 * The connector cannot prevent it; it can say what it means.
 */
function explainListingFailure(error: unknown, parentId: string): unknown {
    if (!(error instanceof URIError)) {
        return error;
    }
    const where = parentId ? `'${parentId}'` : 'this folder';
    return userFacing(new Error(
        `The server sent a badly encoded file name in ${where}, so it could not be listed. `
        + 'A file whose name contains a percent sign is the usual cause.'));
}
