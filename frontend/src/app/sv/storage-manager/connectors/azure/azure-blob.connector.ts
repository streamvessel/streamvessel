import { Injectable, NgZone } from '@angular/core';
import mime from 'mime';
import { catchError, concatMap, defer, from, map, merge, MonoTypeOperatorFunction, Observable, of, Subject, switchMap, tap, throwError } from 'rxjs';
import { Connector, FolderListing, FolderPage, ListOptions, PageOptions } from '../connector';
import { ConnectorCapabilities, ItemCapabilities } from '../capabilities';
import { ConnectionScope, toAbsoluteKey, toRelativeKey } from '../../common/connection-scope';
import { ExplorerItem, parentOf } from '../../common/explorer-item';
import { S3Object } from '../../service/dto/s3-object';
import { ListPage } from '../../service/dto/list-page';
import { ObjectMetadata } from '../../service/dto/ObjectMetadata';
import { BatchPresignResult } from '../../service/dto/BatchPresignResult';
import { SignedLink } from '../../service/dto/signed-link';
import { FileCopiedMoved } from '../../file-actions/file-copy-move/FileCopiedMoved';
import { UploadingFile, tallyParts } from '../../service/dto/uploading-file';
import { UploadProgressEvent } from '../../file-actions/file-upload/file-upload-processor/UploadProgressData';
import { relayUploadOutsideZone, UploadOutcome, UploadProgress } from '../upload-progress';
import { BytesMoved, countPartBytes } from '../../service/bytes-moved';
import { UnsupportedByConnector } from '../../service/dto/unsupported-by-connector';
import { UnfinishedUpload, UnfinishedUploadParts } from '../../service/dto/unfinished-upload';
import { BucketExposure } from '../../service/dto/bucket-exposure';
import { BucketSizeChunk, BucketMetrics } from '../../service/dto/bucket-size';
import { DeletedObjects, DeleteFailure, DeleteStoppedError, StopSignal } from '../../service/dto/delete-summary';
import { PartialDeleteError } from '../../service/dto/partial-delete-error';
import { StoredFile, strongEtag, writeConflictOn412, WrittenFile } from '../../service/dto/stored-file';
import { mapListing } from '../../component/file-explorer/explorer-mappers';
import { outsideZone, outsideZoneToSubscriber } from '../../../../utils/zone';
import { readOnlyProperties } from '../properties-pairs';
import { LocationAddresses } from '../location-addresses';
import { folderChain } from '../folder-chain';
import { asFolderKey } from '../../common/folder-key';
import { encodePathSegments } from '../../common/encode-path-segments';
import { goesUpInOneRequest } from '../../service/multipart-plan';
import { AzureBlobClientService, AzureRequest } from './azure-blob-client.service';
import { abortable, uploadInBlocks } from './azure-block-upload';
import { BlobListing, parseBlobListing, parseContainerListing } from './azure-xml';
import { AzureBlobError } from './azure-errors';
import { normaliseEndpoint } from './azure-endpoint';

/** List Blobs answers at most this many entries per request; so does a view's page. */
export const AZURE_PAGE_SIZE = 1000;
/** Containers listed for the selector before it stops: an account rarely has more than a few. */
const MAX_CONTAINERS = 5000;
const DELETE_CONCURRENCY = 6;
const FIRST_COPY_POLL_MS = 250;
const SLOWEST_COPY_POLL_MS = 5000;
const COPY_POLL_LIMIT_MS = 30 * 60 * 1000;
/** Small files at once on one connection: each is one Put Blob, mostly round trip. */
const AZURE_SMALL_UPLOAD_CONCURRENCY = 4;

const AZURE_CAPABILITIES: ConnectorCapabilities = Object.freeze({
    view: true, properties: true, download: true,
    editText: true, copy: true, move: true, delete: true,
    // No `rename` method: Azure renames nothing in place, so RenameService copies and deletes,
    // as it does on S3.
    rename: true,
    trash: false, export: false, restore: false,
    addRoot: false,
    // Blob versions are not read yet, here or by the backend.
    history: false,
    // No links yet.
    // With the account key. The Share dialog says why a SAS token signs none.
    share: 'presigned',
    // listPaged is a flat listing of a prefix, as on S3.
    search: 'client-walk',
    write: true,
    editProperties: false,
    // A virtual directory is only its blobs, like an S3 prefix; New folder leaves a marker.
    emptyFoldersVanish: true,
    stopFolderDelete: true,
});

/** What the location bar copies for a folder: its URL under `endpoint`, its path, the container's name. */
export function blobAddresses(endpoint: string, scope: ConnectionScope, folderId: string): LocationAddresses {
    return {
        full: {
            text: `${endpoint}/${encodeURIComponent(scope.rootId)}/${encodePathSegments(folderId ?? '')}`, label: 'Copy URL',
        },
        ...(folderId ? { key: { text: folderId, label: 'Copy folder path' } } : {}),
        root: { text: scope.rootId, label: 'Copy container name' },
    };
}

/** A directory of an account with a hierarchical namespace, rather than a file. */
function isDirectory(head: Response): boolean {
    return head.headers.get('x-ms-meta-hdi_isfolder')?.toLowerCase() === 'true';
}

function sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Azure Blob Storage on this device. Roots are containers, folders are virtual directories
 * (`delimiter=/`), and ids are blob names, as S3's are keys. The rules for folders are in
 * `docs/design-notes/azure-connector.md`.
 */
@Injectable({ providedIn: 'root' })
export class AzureBlobConnector implements Connector {

    constructor(private client: AzureBlobClientService,
                private zone: NgZone) {
    }

    /** One object's worth of work, outside the zone: see WebDavConnector.perObject. */
    private perObject<T>(): MonoTypeOperatorFunction<T> {
        return outsideZone(this.zone);
    }

    capabilities(): ConnectorCapabilities {
        return AZURE_CAPABILITIES;
    }

    itemCapabilities(_item: ExplorerItem): ItemCapabilities {
        return {};
    }

    listRoots(connectionId: string): Observable<string[]> {
        return defer(() => from(this.roots(connectionId))).pipe(this.perObject());
    }

    private async roots(connectionId: string): Promise<string[]> {
        const connection = await this.client.connection(connectionId);
        if (connection.container) {
            return [connection.container];
        }
        const names: string[] = [];
        let marker: string | undefined;
        do {
            const response = await this.client.send(connectionId, {
                method: 'GET', query: { comp: 'list', marker, maxresults: String(AZURE_PAGE_SIZE) },
            });
            const page = parseContainerListing(await response.text());
            names.push(...page.names);
            marker = page.nextMarker;
        } while (marker && names.length < MAX_CONTAINERS);
        return names;
    }

    /** Emits once, every page drained, with the folder's own marker first. */
    list(scope: ConnectionScope, parentId: string, opts?: ListOptions): Observable<S3Object[]> {
        return defer(() => from(this.wholeFolder(scope, asFolderKey(parentId), opts?.foldersOnly)))
            .pipe(this.perObject());
    }

    private async wholeFolder(scope: ConnectionScope, prefix: string, foldersOnly?: boolean): Promise<S3Object[]> {
        const rows: S3Object[] = [this.marker(scope, prefix)];
        let marker: string | undefined;
        do {
            const page = await this.listBlobs(scope, prefix, { delimiter: '/', marker });
            const objects = this.folderRows(scope, prefix, page);
            rows.push(...(foldersOnly ? objects.filter(o => o.key.endsWith('/')) : objects));
            marker = page.nextMarker;
        } while (marker);
        return rows;
    }

    listItems(scope: ConnectionScope, parentId: string, opts?: ListOptions): Observable<FolderListing> {
        // mapListing wants the slash-free relative prefix (see S3Connector.listItems).
        const base = toRelativeKey(scope, parentId).replace(/\/$/, '');
        return this.list(scope, parentId, opts).pipe(map(rows => {
            const listing = mapListing(base, rows, scope);
            return {
                rows: opts?.foldersOnly ? listing.rows.filter(r => r.isFolder) : listing.rows,
                folderPermission: listing.folderPermission,
            };
        }));
    }

    /** One List Blobs request, at most 1000 entries. Only the first page carries the folder's marker. */
    listItemsPage(scope: ConnectionScope, parentId: string, opts?: PageOptions): Observable<FolderPage> {
        const prefix = asFolderKey(parentId);
        const base = toRelativeKey(scope, parentId).replace(/\/$/, '');
        return defer(() => from(this.listBlobs(scope, prefix, { delimiter: '/', marker: opts?.token }))).pipe(
            map(page => {
                const objects = this.folderRows(scope, prefix, page);
                const listing = mapListing(base, opts?.token ? objects : [this.marker(scope, prefix), ...objects], scope);
                return {
                    rows: opts?.foldersOnly ? listing.rows.filter(r => r.isFolder) : listing.rows,
                    ...(opts?.token ? {} : { folderPermission: listing.folderPermission }),
                    ...(page.nextMarker ? { nextToken: page.nextMarker } : {}),
                };
            }),
            this.perObject());
    }

    /** The blob's properties, or a one-entry listing of `<name>/`, mapped as the parent's listing would. */
    item(scope: ConnectionScope, id: string): Observable<ExplorerItem | undefined> {
        const bare = (id ?? '').replace(/\/$/, '');
        if (!bare) { return of(undefined); }
        const base = toRelativeKey(scope, parentOf(bare)).replace(/\/$/, '');
        const asRow = (object: S3Object | undefined) => object ? mapListing(base, [object], scope).rows[0] : undefined;
        return defer(() => from(this.describe(scope, bare, id.endsWith('/')))).pipe(map(asRow), this.perObject());
    }

    private async describe(scope: ConnectionScope, bare: string, folderOnly: boolean): Promise<S3Object | undefined> {
        if (!folderOnly) {
            const head = await this.head(scope, bare);
            if (head) {
                return isDirectory(head)
                    ? this.row(scope, bare + '/', 0, '')
                    : this.row(scope, bare, Number(head.headers.get('content-length') ?? 0),
                        head.headers.get('last-modified') ?? '');
            }
        }
        const page = await this.listBlobs(scope, bare + '/', { delimiter: '/', max: 1 });
        return page.blobs.length || page.prefixes.length ? this.row(scope, bare + '/', 0, '') : undefined;
    }

    private async head(scope: ConnectionScope, key: string): Promise<Response | undefined> {
        try {
            return await this.client.send(scope.connectionId, { method: 'HEAD', container: scope.rootId, blob: key });
        } catch (error) {
            if ((error as AzureBlobError)?.status === 404) {
                return undefined;
            }
            throw error;
        }
    }

    locationAddresses(scope: ConnectionScope, folderId: string): Observable<LocationAddresses | undefined> {
        return defer(() => from(this.client.connection(scope.connectionId))).pipe(
            map(connection => blobAddresses(normaliseEndpoint(connection.endpoint), scope, folderId)),
            catchError(() => of(undefined)));
    }

    /** Ids encode the hierarchy, so this answers without a request, as on S3. */
    ancestors(scope: ConnectionScope, folderId: string): Observable<ExplorerItem[]> {
        return folderChain(scope, folderId);
    }

    /**
     * Every blob under the folder, at any depth. One subscription drains every page (see
     * `S3Service.listFilesWithCommonPrefixPaged`). Directory blobs are left out: copied, each would
     * land as a file.
     */
    listPaged(scope: ConnectionScope, parentId: string, startToken?: string): Observable<ListPage> {
        const prefix = asFolderKey(parentId);
        return new Observable<ListPage>(subscriber => {
            const controller = new AbortController();
            const walk = async () => {
                let marker = startToken;
                do {
                    const page = await this.listBlobs(scope, prefix, { marker, signal: controller.signal });
                    if (controller.signal.aborted) { return; }
                    marker = page.nextMarker;
                    subscriber.next({
                        files: page.blobs.filter(blob => !blob.directory)
                            .map(blob => this.row(scope, blob.name, blob.size, blob.lastModified)),
                        ...(marker ? { nextContinuationToken: marker } : {}),
                    });
                } while (marker && !controller.signal.aborted);
                subscriber.complete();
            };
            walk().catch(error => {
                if (!controller.signal.aborted) {
                    subscriber.error(error);
                }
            });
            return () => controller.abort();
        }).pipe(this.perObject());
    }

    createFolder(scope: ConnectionScope, parentId: string, name: string): Observable<S3Object> {
        const key = asFolderKey(asFolderKey(parentId) + name);
        return this.request(scope, {
            method: 'PUT', blob: key, headers: { 'x-ms-blob-type': 'BlockBlob' }, body: new Blob([]),
        }).pipe(map(() => this.row(scope, key, 0, new Date().toUTCString())), this.perObject());
    }

    /** Already gone counts as deleted. Snapshots go with the blob, which Azure otherwise refuses. */
    delete(scope: ConnectionScope, id: string): Observable<unknown> {
        return defer(() => from(this.deleteBlob(scope, id))).pipe(this.perObject());
    }

    private async deleteBlob(scope: ConnectionScope, key: string, signal?: AbortSignal): Promise<void> {
        try {
            await this.client.send(scope.connectionId, {
                method: 'DELETE', container: scope.rootId, blob: key,
                headers: { 'x-ms-delete-snapshots': 'include' }, signal,
            });
        } catch (error) {
            if ((error as AzureBlobError)?.status !== 404) {
                throw error;
            }
        }
    }

    /** Files first, a page at a time, then directory blobs, deepest first: Azure refuses to delete one
     *  that still holds something. `stop` ends it between pages. */
    deletePrefix(scope: ConnectionScope, id: string, onDeleted?: DeletedObjects, stop?: StopSignal): Observable<unknown> {
        const prefix = asFolderKey(id);
        return defer(() => from(this.deleteAll(scope, prefix, onDeleted, stop))).pipe(this.perObject());
    }

    private async deleteAll(scope: ConnectionScope, prefix: string, onDeleted?: DeletedObjects,
                            stop?: StopSignal): Promise<number> {
        const directories: string[] = [];
        const errors: DeleteFailure[] = [];
        let deleted = 0;
        let marker: string | undefined;
        const remove = async (keys: string[], fullIsFine = false) => {
            const { gone, refused, noAnswer } = await this.deleteEach(scope, keys);
            errors.push(...refused.filter(({ status }) => !(fullIsFine && status === 409))
                .map(({ key, status, code }) => ({ key, code: code ?? String(status) })));
            if (gone.length) {
                deleted += gone.length;
                onDeleted?.({ count: gone.length, keys: gone });
            }
            if (noAnswer) {
                throw noAnswer;
            }
        };
        do {
            if (stop?.requested) {
                throw errors.length ? new PartialDeleteError(deleted, errors, true) : new DeleteStoppedError();
            }
            const page = await this.listBlobs(scope, prefix, { marker });
            const files = page.blobs.filter(blob => !blob.directory).map(blob => blob.name);
            directories.push(...page.blobs.filter(blob => blob.directory).map(blob => blob.name));
            await remove(files);
            marker = page.nextMarker;
        } while (marker);
        const bare = prefix.replace(/\/$/, '');
        const own = bare ? await this.head(scope, bare).catch(error => {
            // A token may delete and not read, and the files are gone by now.
            if ((error as AzureBlobError)?.status === 403) {
                return undefined;
            }
            throw error;
        }) : undefined;
        if (own && isDirectory(own)) {
            directories.push(bare);
        }
        // At one depth none holds another.
        const depth = (name: string) => name.split('/').length;
        for (const level of [...new Set(directories.map(depth))].sort((a, b) => b - a)) {
            // One that still holds something keeps it: a file refused above, or written meanwhile.
            await remove(directories.filter(name => depth(name) === level), true);
        }
        if (errors.length) {
            throw new PartialDeleteError(deleted, errors);
        }
        return deleted;
    }

    /** A refusal is that blob's own, and the rest go on. Without an answer no more are sent. */
    private async deleteEach(scope: ConnectionScope, keys: string[]): Promise<{
        gone: string[]; refused: { key: string; status: number; code?: string }[]; noAnswer?: unknown;
    }> {
        const gone: string[] = [];
        const refused: { key: string; status: number; code?: string }[] = [];
        let noAnswer: unknown;
        let next = 0;
        const worker = async () => {
            while (next < keys.length && !noAnswer) {
                const key = keys[next++];
                try {
                    await this.deleteBlob(scope, key);
                    gone.push(key);
                } catch (error) {
                    if (error instanceof AzureBlobError) {
                        refused.push({ key, status: error.status, code: error.code });
                    } else {
                        noAnswer ??= error;
                    }
                }
            }
        };
        await Promise.all(Array.from({ length: Math.min(DELETE_CONCURRENCY, keys.length) }, worker));
        return { gone, refused, noAnswer };
    }

    /** The same container on the same connection. Two connections never count as one account. */
    sameBucket(a: ConnectionScope, b: ConnectionScope): Observable<boolean> {
        return of(a.connectionId === b.connectionId && a.rootId === b.rootId);
    }

    /** Within one connection Azure moves the bytes, and a move deletes the source after. Between two,
     *  whose credentials differ, they go through the browser. */
    copy(scope: ConnectionScope, sourceObject: S3Object, destinationRootId: string, destinationId: string,
         deleteAfterCopy: boolean, destinationScope?: ConnectionScope, onProgress?: BytesMoved): Observable<FileCopiedMoved> {
        const destination: ConnectionScope = { ...(destinationScope ?? scope), rootId: destinationRootId };
        const source: ConnectionScope = { ...scope, rootId: sourceObject.bucket || scope.rootId };
        if (destination.connectionId !== source.connectionId) {
            // clampCrossConnectionMove has already made a move between connections a copy.
            return this.relay(source, sourceObject, destination, destinationId, onProgress)
                .pipe(outsideZoneToSubscriber(this.zone));
        }
        if (destination.rootId === source.rootId && destinationId === sourceObject.key) {
            return of({ sourceObject, destinationObject: sourceObject, moved: false, skipped: true } as FileCopiedMoved);
        }
        return defer(() => from(this.serverCopy(source, sourceObject.key, destination, destinationId))).pipe(
            switchMap(() => deleteAfterCopy ? from(this.deleteBlob(source, sourceObject.key)) : of(undefined)),
            map(() => {
                onProgress?.(sourceObject.size);
                return {
                    sourceObject,
                    destinationObject: this.row(destination, destinationId, sourceObject.size, new Date().toUTCString()),
                    moved: deleteAfterCopy,
                };
            }),
            outsideZoneToSubscriber(this.zone));
    }

    /** Resolves only once `x-ms-copy-status` says success, because a move deletes the source next.
     *  Under SharedKey the request's own signature authorises a source in the same account. */
    private async serverCopy(source: ConnectionScope, sourceKey: string, destination: ConnectionScope,
                             destinationKey: string): Promise<void> {
        const credentials = await this.client.credentials(source.connectionId);
        const response = await this.client.send(destination.connectionId, {
            method: 'PUT', container: destination.rootId, blob: destinationKey,
            headers: { 'x-ms-copy-source': this.client.blobUrl(credentials, source.rootId, sourceKey) },
        });
        const copyId = response.headers.get('x-ms-copy-id');
        let status = response.headers.get('x-ms-copy-status');
        const deadline = Date.now() + COPY_POLL_LIMIT_MS;
        let wait = FIRST_COPY_POLL_MS;
        while (status === 'pending') {
            if (Date.now() > deadline) {
                throw new Error('Azure is still copying that file. It will finish on its own; open the folder again later.');
            }
            await sleep(wait);
            wait = Math.min(wait * 2, SLOWEST_COPY_POLL_MS);
            const head = await this.head(destination, destinationKey);
            if (copyId && head?.headers.get('x-ms-copy-id') !== copyId) {
                // Another write's outcome is not this copy's, and a move deletes the source on success.
                throw new Error('Something else wrote that file while Azure was copying it.');
            }
            status = head?.headers.get('x-ms-copy-status') ?? 'failed';
        }
        if (!status) {
            // Hidden by a CORS rule that does not expose it: the copy may still be running.
            throw new Error('Azure did not say whether the copy finished, so the original was kept. '
                + 'The storage account\'s CORS rule must expose the x-ms-copy-status header.');
        }
        if (status !== 'success') {
            throw new Error(`Azure could not copy that file (${status}).`);
        }
    }

    private relay(source: ConnectionScope, sourceObject: S3Object, destination: ConnectionScope,
                  destinationId: string, onProgress?: BytesMoved): Observable<FileCopiedMoved> {
        return this.request(source, { method: 'GET', blob: sourceObject.key }).pipe(
            switchMap(response => from(response.blob())),
            switchMap(blob => this.writeBlob(destination, destinationId, blob, blob.type || undefined,
                onProgress && countPartBytes(onProgress))),
            map(written => ({ sourceObject, destinationObject: written, moved: false })));
    }

    /** Unwrapped: callers draw the zone boundary. */
    private writeBlob(scope: ConnectionScope, key: string, body: Blob, contentType: string | undefined,
                      onProgress?: (partNumber: number, loaded: number) => void,
                      tally?: ReturnType<typeof tallyParts>): Observable<S3Object> {
        if (goesUpInOneRequest(body.size)) {
            return abortable(signal => this.client.send(scope.connectionId, {
                method: 'PUT', container: scope.rootId, blob: key,
                headers: { 'x-ms-blob-type': 'BlockBlob', 'content-type': contentType || 'application/octet-stream' },
                body, signal,
            })).pipe(map(() => {
                tally?.onPlanned?.(1);
                tally?.onPartSucceeded?.();
                onProgress?.(1, body.size);
                return this.row(scope, key, body.size, new Date().toUTCString());
            }));
        }
        return uploadInBlocks(this.client, scope, key, body, contentType, { onProgress, ...(tally ?? {}) }).pipe(
            map(() => this.row(scope, key, body.size, new Date().toUTCString())));
    }

    /** Readings as blocks land (fetch reports none within one), the outcome in the caller's zone. */
    upload(scope: ConnectionScope, file: UploadingFile, onProgress?: UploadProgress): Observable<UploadOutcome> {
        const body = file.fileHandle.file;
        const readings = new Subject<number>();
        const transfer = this.writeBlob(scope, file.key, body, body.type || undefined,
            countPartBytes(loaded => readings.next(loaded)), tallyParts(file)).pipe(
            tap({ next: () => readings.complete(), error: () => readings.complete() }),
            map(() => ({ status: 'completed', loaded: body.size, total: body.size, uploadingFile: file } as UploadProgressEvent)));
        const reported = readings.pipe(map(loaded => ({
            status: 'uploading', loaded, total: body.size, uploadingFile: file,
        } as UploadProgressEvent)));
        return merge(of({ status: 'uploading', loaded: 0, total: body.size, uploadingFile: file } as UploadProgressEvent),
                     reported, transfer)
            .pipe(relayUploadOutsideZone(this.zone, onProgress));
    }

    /** Small files several at once, a large one (whose blocks already run in parallel) on its own. */
    uploadConcurrency(_scope: ConnectionScope, file: UploadingFile): number {
        return goesUpInOneRequest(file.fileHandle.file.size) ? AZURE_SMALL_UPLOAD_CONCURRENCY : 1;
    }

    releaseBatch(_batchId: string): void {
    }

    releaseAll(): void {
    }

    downloadStream(scope: ConnectionScope, id: string): Observable<ReadableStream> {
        return this.request(scope, { method: 'GET', blob: id }).pipe(map(response => response.body!));
    }

    /** An object URL of the whole file: under SharedKey no plain URL opens a blob. */
    mediaUrl(scope: ConnectionScope, id: string): Observable<{ presignedLink: string }> {
        return this.request(scope, { method: 'GET', blob: id }).pipe(
            switchMap(response => from(response.blob())),
            map(blob => ({ presignedLink: URL.createObjectURL(blob) })),
            this.perObject());
    }

    /** A ranged Get Blob. An empty blob answers 416 to any range, which is an empty head. */
    readHead(scope: ConnectionScope, id: string, maxBytes: number): Observable<Blob> {
        return this.request(scope, {
            method: 'GET', blob: id, headers: { 'x-ms-range': `bytes=0-${Math.max(0, maxBytes - 1)}` },
        }).pipe(
            switchMap(response => from(response.blob())),
            catchError(error => (error as AzureBlobError)?.status === 416 ? of(new Blob([])) : throwError(() => error)),
            this.perObject());
    }

    relativeRoot(scope: ConnectionScope): string {
        return toAbsoluteKey(scope, '');
    }

    /** Azure's ETag is strong, so a save can be conditional on it. */
    readFile(scope: ConnectionScope, id: string): Observable<StoredFile> {
        return this.request(scope, { method: 'GET', blob: id }).pipe(
            switchMap(response => from(response.arrayBuffer()).pipe(map(buffer => ({
                bytes: new Uint8Array(buffer),
                etag: strongEtag(response.headers.get('etag')),
            })))),
            this.perObject());
    }

    /** Put Blob of the whole file, conditional on `ifMatch` (412 becomes WriteConflict). */
    writeFile(scope: ConnectionScope, id: string, body: Blob, ext: string, ifMatch?: string): Observable<WrittenFile> {
        const contentType = mime.getType(ext) ?? 'text/plain';
        return this.request(scope, {
            method: 'PUT', blob: id,
            headers: {
                'x-ms-blob-type': 'BlockBlob', 'content-type': contentType,
                ...(ifMatch ? { 'if-match': ifMatch } : {}),
            },
            body,
        }).pipe(
            map(response => ({
                ...this.row(scope, id, body.size, new Date().toUTCString()),
                etag: strongEtag(response.headers.get('etag')),
            })),
            writeConflictOn412(ifMatch),
            this.perObject());
    }

    getProperties(scope: ConnectionScope, id: string): Observable<ObjectMetadata> {
        return this.request(scope, { method: 'HEAD', blob: id }).pipe(
            map(response => readOnlyProperties([
                ['Size', response.headers.get('content-length')],
                ['Last modified', response.headers.get('last-modified')],
                ['Content type', response.headers.get('content-type')],
                ['ETag', response.headers.get('etag')],
                ['Blob type', response.headers.get('x-ms-blob-type')],
                ['Access tier', response.headers.get('x-ms-access-tier')],
                ['Content MD5', response.headers.get('content-md5')],
            ])),
            this.perObject());
    }

    setProperties(_scope: ConnectionScope, _id: string, _properties: ObjectMetadata): Observable<ObjectMetadata> {
        return this.refuse('setProperties');
    }

    share(scope: ConnectionScope, id: string, duration: number): Observable<SignedLink> {
        return defer(() => this.client.shareUrl(scope.connectionId, scope.rootId, id, duration)).pipe(
            map(presignedLink => ({ presignedLink })));
    }

    /** One result per file, in order; a file that cannot be signed does not stop the others. */
    shareBatch(scope: ConnectionScope, ids: string[], duration: number): Observable<BatchPresignResult> {
        return from(ids).pipe(concatMap(key => this.share(scope, key, duration).pipe(
            map(({ presignedLink }) => ({ key, presignedLink })),
            catchError(error => of({ key, error: (error as Error)?.message ?? String(error) })))));
    }

    // ── Not served yet ─────────────────────────────────────────────────────────────────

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

    // ── Internals ──────────────────────────────────────────────────────────────────────

    /** One request in the scope's container. A factory: a retry re-sends it. */
    private request(scope: ConnectionScope, request: Omit<AzureRequest, 'container'>): Observable<Response> {
        return defer(() => from(this.client.send(scope.connectionId, { ...request, container: scope.rootId })));
    }

    private async listBlobs(scope: ConnectionScope, prefix: string,
                            options: { delimiter?: string; marker?: string; max?: number; signal?: AbortSignal }): Promise<BlobListing> {
        const response = await this.client.send(scope.connectionId, {
            method: 'GET', container: scope.rootId,
            query: {
                restype: 'container', comp: 'list', include: 'metadata',
                prefix: prefix || undefined,
                delimiter: options.delimiter,
                marker: options.marker,
                maxresults: String(options.max ?? AZURE_PAGE_SIZE),
            },
            signal: options.signal,
        });
        return parseBlobListing(await response.text());
    }

    /** The folder's own marker is left out, since `marker` answers for it. A directory blob is the
     *  folder it names, unless the page already lists that prefix. */
    private folderRows(scope: ConnectionScope, prefix: string, page: BlobListing): S3Object[] {
        const folders = new Set(page.prefixes);
        const rows = page.prefixes.map(name => this.row(scope, name, 0, ''));
        for (const blob of page.blobs) {
            if (blob.name === prefix || blob.name.endsWith('/')) {
                continue;
            }
            if (blob.directory) {
                const folder = blob.name + '/';
                if (!folders.has(folder)) {
                    folders.add(folder);
                    rows.push(this.row(scope, folder, 0, blob.lastModified));
                }
                continue;
            }
            rows.push(this.row(scope, blob.name, blob.size, blob.lastModified));
        }
        return rows;
    }

    /** The row that answers for the listed folder itself, lifted by mapListing into folderPermission. */
    private marker(scope: ConnectionScope, prefix: string): S3Object {
        return this.row(scope, prefix, 0, '');
    }

    /** Every row carries the scope's ceiling, undefined for a device connection: unrestricted. */
    private row(scope: ConnectionScope, key: string, size: number, lastModified: string): S3Object {
        return { bucket: scope.rootId, key, size: Number.isFinite(size) ? size : 0, lastModified,
                 permission: scope.permission };
    }

    private refuse<T>(operation: string): Observable<T> {
        return throwError(() => new UnsupportedByConnector(operation, 'azure'));
    }
}
