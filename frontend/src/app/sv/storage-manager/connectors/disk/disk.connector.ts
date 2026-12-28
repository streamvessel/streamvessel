import { Injectable, NgZone } from '@angular/core';
import { catchError, defer, from, map, MonoTypeOperatorFunction, Observable, of, switchMap, throwError } from 'rxjs';
import { Connector, FolderListing, FolderPage, ListOptions, PageOptions } from '../connector';
import { ConnectorCapabilities, ItemCapabilities } from '../capabilities';
import { ConnectionScope } from '../../common/connection-scope';
import { ExplorerItem, parentOf } from '../../common/explorer-item';
import { S3Object } from '../../service/dto/s3-object';
import { ListPage } from '../../service/dto/list-page';
import { ObjectMetadata } from '../../service/dto/ObjectMetadata';
import { BatchPresignResult } from '../../service/dto/BatchPresignResult';
import { FileCopiedMoved } from '../../file-actions/file-copy-move/FileCopiedMoved';
import { UploadOutcome } from '../upload-progress';
import { UnsupportedByConnector } from '../../service/dto/unsupported-by-connector';
import { PartSpan, rangeHeader } from '../../service/dto/byte-span';
import { UnfinishedUpload, UnfinishedUploadParts } from '../../service/dto/unfinished-upload';
import { BucketExposure } from '../../service/dto/bucket-exposure';
import { BucketSizeChunk, BucketMetrics } from '../../service/dto/bucket-size';
import { StoredFile, WrittenFile } from '../../service/dto/stored-file';
import { PlacePermission } from '../../common/access-level';
import { mapListing } from '../../component/file-explorer/explorer-mappers';
import { WalkResumePoints } from '../../common/walk-resume-points';
import { folderOnlyFor } from '../folder-only';
import { folderChain } from '../folder-chain';
import { asFolderKey } from '../../common/folder-key';
import { readOnlyProperties } from '../properties-pairs';
import { outsideZone, outsideZoneToSubscriber } from '../../../../utils/zone';
import { readHeadToBlob, readToBlob } from '../../common/read-to-blob';
import { SourceChangedError } from '../../service/multipart-errors';
import { userFacing } from '../../../../service/user-facing-error';
import { DiskEntry, DiskFailure, DiskPage, LocalDisk } from '../../../../service/runtime/local-disk';
import { diskId, hiddenInViews } from './disk-ids';

/**
 * Read only in this build: the writes, and with them `write`, `move`, `delete` and `rename`, come
 * with the main process's write half. `copy` is copying OUT, which the relay does from
 * `downloadStream`. `download` is off because a file on this computer needs no download.
 */
const DISK_CAPABILITIES: ConnectorCapabilities = Object.freeze({
    view: true, properties: true, copy: true,
    download: false, editText: false, move: false, delete: false, rename: false,
    trash: false, export: false, addRoot: false, restore: false, history: false,
    share: 'none', search: 'client-walk',
    write: false,
    editProperties: false,
    emptyFoldersVanish: false,
    stopFolderDelete: false,
    caseInsensitiveNames: true,
});

/** Every row, the listed folder's included: nothing here can be changed yet. */
const STAMP: PlacePermission = 'READ';

/** What a read the disk refused says, by Node's code; anything else keeps main's own words. */
const SAID: Record<string, string> = {
    ENOENT: 'This is no longer on this computer.',
    ENOTDIR: 'This is no longer on this computer.',
    EACCES: 'Windows did not allow this to be read.',
    EPERM: 'Windows did not allow this to be read.',
    EBUSY: 'Another program is using this file.',
    ERESTARTED: 'The disk service restarted. Try again.',
};

/** What an `svfile:` status says went wrong, as the disk would have said it. */
const FAILED_READ: Record<number, string> = { 404: 'ENOENT', 403: 'EACCES', 423: 'EBUSY' };

/** A disk failure with words for the person reading it, so the explorer shows them. */
export function explained(error: unknown): unknown {
    if (!(error instanceof DiskFailure)) { return error; }
    return userFacing(new DiskFailure(error.code, SAID[error.code] ?? error.message));
}

/**
 * Whether a walk passes by a subfolder whose open failed: any disk failure but a restart of the
 * disk process, which says nothing about the folder and would pass by every one after it.
 */
function isSkippable(error: unknown): boolean {
    return error instanceof DiskFailure && error.code !== 'ERESTARTED';
}

/** What a page token's cursor failing with means: the disk process no longer holds it. */
const CURSOR_GONE = new Set(['ECURSOR', 'ERESTARTED']);

function pageToken(shown: number, cursor: string): string {
    return `${shown}:${cursor}`;
}

function parsePageToken(token: string): { shown: number; cursor: string } {
    const at = token.indexOf(':');
    const shown = Number(token.slice(0, at));
    if (at < 1 || !Number.isInteger(shown) || shown < 0) throw new DiskFailure('EINVAL', 'That listing is not open.');
    return { shown, cursor: token.slice(at + 1) };
}

/** The rows of one disk page under `folder`, as a listing gives them. */
function rowsOf(scope: ConnectionScope, folder: string, entries: readonly DiskEntry[]): S3Object[] {
    return entries.map(entry => ({
        bucket: scope.rootId,
        key: folder + entry.name + (entry.kind === 'folder' ? '/' : ''),
        size: entry.kind === 'file' ? entry.size ?? 0 : 0,
        lastModified: entry.modified !== undefined ? new Date(entry.modified).toISOString() : '',
        permission: STAMP,
    }));
}

/** The row that answers for the listed folder itself, which `mapListing` lifts into `folderPermission`. */
function markerFor(scope: ConnectionScope, folder: string): S3Object {
    return { bucket: scope.rootId, key: folder, size: 0, lastModified: '', permission: STAMP };
}

/**
 * This PC: the disk of the computer the desktop app runs on, through `LocalDisk`. A root is a place
 * (`home`, `documents`, `drive-c`) and an id a forward-slash path under it, so `rootPrefix` is never
 * set and ids are absolute and relative at once. Nothing S3 reaches here or crosses to main.
 */
@Injectable({ providedIn: 'root' })
export class DiskConnector implements Connector {

    private readonly resumePoints = new WalkResumePoints();

    constructor(private disk: LocalDisk, private zone: NgZone) {
    }

    /** Each call crosses to main and back, several turns of the loop: outside the zone, once. */
    private perObject<T>(): MonoTypeOperatorFunction<T> {
        return outsideZone(this.zone);
    }

    capabilities(): ConnectorCapabilities {
        return DISK_CAPABILITIES;
    }

    itemCapabilities(_item: ExplorerItem): ItemCapabilities {
        return {};
    }

    listRoots(_connectionId: string): Observable<string[]> {
        return this.ask(() => this.disk.roots());
    }

    /** Emits once: the marker first, then every row, `desktop.ini` and `Thumbs.db` left out. */
    list(scope: ConnectionScope, parentId: string, opts?: ListOptions): Observable<S3Object[]> {
        const folder = asFolderKey(diskId(parentId));
        return this.drain(scope, folder, opts?.foldersOnly).pipe(map(rows => [markerFor(scope, folder), ...rows]));
    }

    listItems(scope: ConnectionScope, parentId: string, opts?: ListOptions): Observable<FolderListing> {
        return this.list(scope, parentId, opts).pipe(
            map(objects => this.listing(scope, parentId, objects)));
    }

    /**
     * One disk page, at most 1000 rows. The token is how many entries came before it and the disk
     * process's cursor. That cursor closes after a minute unread, or with the process; the page
     * then lists the folder again and skips what was shown, so a pause never ends the list.
     */
    listItemsPage(scope: ConnectionScope, parentId: string, opts?: PageOptions): Observable<FolderPage> {
        return defer(() => {
            const folder = asFolderKey(diskId(parentId));
            const foldersOnly = !!opts?.foldersOnly;
            const resumed = opts?.token ? parsePageToken(opts.token) : undefined;
            const page = resumed
                ? this.disk.nextPage(resumed.cursor).catch(error => {
                    if (!(error instanceof DiskFailure) || !CURSOR_GONE.has(error.code)) throw error;
                    return this.pageAfter(scope.rootId, folder, foldersOnly, resumed.shown);
                })
                : this.disk.openPage(scope.rootId, folder, foldersOnly);
            return from(page).pipe(map(({ entries, cursor }) => {
                const shown = (resumed?.shown ?? 0) + entries.length;
                const rows = rowsOf(scope, folder, entries.filter(entry => !hiddenInViews(entry.name)));
                const objects = resumed ? rows : [markerFor(scope, folder), ...rows];
                const listing = this.listing(scope, parentId, objects);
                return { ...listing, ...(cursor ? { nextToken: pageToken(shown, cursor) } : {}) };
            }));
        }).pipe(this.explain(), this.perObject());
    }

    /** The page that starts after the first `shown` entries of a folder listed afresh. */
    private async pageAfter(rootId: string, folder: string, foldersOnly: boolean, shown: number): Promise<DiskPage> {
        let page = await this.disk.openPage(rootId, folder, foldersOnly);
        let skip = shown;
        while (skip >= page.entries.length && page.cursor) {
            skip -= page.entries.length;
            page = await this.disk.nextPage(page.cursor);
        }
        return { ...page, entries: page.entries.slice(Math.min(skip, page.entries.length)) };
    }

    /** One `stat`, stamped as the folder's listing would stamp it. */
    item(scope: ConnectionScope, id: string): Observable<ExplorerItem | undefined> {
        return defer(() => {
            const bare = diskId(id).replace(/\/$/, '');
            if (!bare) { return of(undefined); }
            const parent = asFolderKey(parentOf(bare));
            return from(this.disk.stat(scope.rootId, bare)).pipe(
                map(entry => entry ? this.listing(scope, parent, rowsOf(scope, parent, [entry])).rows[0] : undefined),
                folderOnlyFor(id));
        }).pipe(this.explain(), this.perObject());
    }

    ancestors(scope: ConnectionScope, folderId: string): Observable<ExplorerItem[]> {
        return folderChain(scope, folderId);
    }

    /**
     * A walk of the whole folder, one page per disk page, depth first. Every folder is a zero-size
     * `<name>/` entry, so a copy makes the empty ones too, and a link is never descended into: a
     * junction back to an ancestor would loop. `desktop.ini` and `Thumbs.db` are walked like any
     * file, or a moved folder would be left behind non-empty.
     *
     * Self-draining. The token names the walk, as WebDAV's does (`WalkResumePoints`).
     */
    listPaged(scope: ConnectionScope, parentId: string, startToken?: string): Observable<ListPage> {
        return new Observable<ListPage>(subscriber => {
            let cancelled = false;
            const abort = new AbortController();
            const start = asFolderKey(diskId(parentId ?? ''));
            // No cap on folders, unlike WebDAV's walk: it follows no link, junction or mount point
            // (main marks every one, from the entry itself, never through it), so a folder has one
            // route and nothing loops, and `visited` stays empty. `queue` is a stack of the folders
            // still to list, depth first, so it holds the unlisted siblings along one path. Stop is
            // the brake.
            const point = startToken
                ? this.resumePoints.take(startToken)
                : { queue: [start], visited: new Set<string>() };
            const stack = point.queue;
            const token = this.resumePoints.open(point);
            const walk = async () => {
                while (stack.length && !cancelled) {
                    const current = stack.pop()!;
                    const folders: string[] = [];
                    // The walked folder itself, as an S3 listing carries its own marker.
                    let files: S3Object[] = current && current === start && !startToken
                        ? [markerFor(scope, current)] : [];
                    let cursor: string | undefined;
                    let first = true;
                    try {
                        while (first || cursor) {
                            const page: DiskPage = first
                                ? await this.disk.openPage(scope.rootId, current, false, abort.signal)
                                : await this.disk.nextPage(cursor!, abort.signal);
                            first = false;
                            cursor = page.cursor;
                            for (const entry of page.entries) {
                                if (entry.kind === 'folder' && entry.link) continue;
                                const [row] = rowsOf(scope, current, [entry]);
                                files.push(row);
                                if (entry.kind === 'folder') folders.push(row.key);
                            }
                            if (cancelled) break;
                        }
                    } catch (error) {
                        if (cancelled) {
                            stack.push(current);
                            return;
                        }
                        // A subfolder that will not open (`System Volume Information`, parts of
                        // AppData, one gone since its parent was listed, an offline cloud folder)
                        // holds nothing the walk could read: it is passed by, as Explorer's own
                        // search does, and its `<name>/` entry, already emitted, stands for it.
                        // The start folder fails.
                        if (first && current !== start && isSkippable(error)) continue;
                        throw error;
                    }
                    if (cancelled) {
                        if (cursor) this.disk.closePage(cursor).catch(() => undefined);
                        stack.push(current);
                        return;
                    }
                    // Reversed onto the stack, so the first folder listed is the next one walked.
                    for (let i = folders.length - 1; i >= 0; i--) stack.push(folders[i]);
                    subscriber.next({ files, nextContinuationToken: stack.length ? token : undefined });
                    files = [];
                }
                if (!cancelled) {
                    this.resumePoints.close(token);
                    subscriber.complete();
                }
            };
            walk().catch(error => {
                if (!cancelled) {
                    this.resumePoints.close(token);
                    subscriber.error(explained(error));
                }
            });
            return () => {
                cancelled = true;
                abort.abort();
                this.resumePoints.pause(token);
            };
        }).pipe(this.perObject());
    }

    /**
     * The file through a one-fetch `svfile:` token, which main spends when this response ends. A
     * folder answers an empty stream: the walk's `<name>/` entries are copied as folder markers.
     * It runs in the zone it is asked from, as every connector's does: the copy relay asks outside.
     */
    downloadStream(scope: ConnectionScope, id: string): Observable<ReadableStream> {
        return defer(() => {
            const key = diskId(id);
            if (key === '' || key.endsWith('/')) {
                return of(new ReadableStream({ start: controller => controller.close() }));
            }
            return this.fetched(scope, key).pipe(map(response => response.body));
        }).pipe(this.explain());
    }

    /** A viewer token, which answers Range, so a video seeks without reading the whole file. */
    mediaUrl(scope: ConnectionScope, id: string): Observable<{ presignedLink: string }> {
        return this.viewerUrl(scope, id).pipe(map(presignedLink => ({ presignedLink })));
    }

    streamingUrl(scope: ConnectionScope, id: string): Observable<string | undefined> {
        return this.viewerUrl(scope, id);
    }

    readHead(scope: ConnectionScope, id: string, maxBytes: number): Observable<Blob> {
        return defer(() => this.fetched(scope, diskId(id), maxBytes > 0 ? `bytes=0-${maxBytes - 1}` : undefined)).pipe(
            switchMap(response => response.body ? readHeadToBlob(response.body, maxBytes) : of(new Blob([]))),
            this.explain(), this.perObject());
    }

    /**
     * One part of a copy to S3, through a one-fetch token and a Range fetch: main reads the span and
     * spends the token when the response ends. The total in `Content-Range` is the file's size now,
     * so a file that grew or shrank since the copy began fails rather than mixing two revisions; a
     * rewrite in place at the same length is not seen, as no part carries a revision. A failed fetch
     * or body read is a disk failure, not a lost network: the S3 write that asks would otherwise
     * take it for its own host. Unsubscribing
     * aborts the fetch. Read outside the zone, a task per chunk, and delivered to the zone it was
     * asked from: the device write that asks runs outside, the account write brings each part in.
     */
    readRange(scope: ConnectionScope, id: string, span: PartSpan, size: number): Observable<Blob> {
        return new Observable<Response>(subscriber => {
            const abort = new AbortController();
            let answered = false;
            const asking = this.fetched(scope, diskId(id), rangeHeader(span), abort.signal)
                .subscribe({
                    next: response => {
                        answered = true;
                        subscriber.next(response);
                    },
                    error: error => subscriber.error(error),
                    complete: () => subscriber.complete(),
                });
            return () => {
                asking.unsubscribe();
                // Once answered, the body is read below, and cancelling that reader stops it: an
                // abort now would fail the read in flight ("BodyStreamBuffer was aborted").
                if (!answered) { abort.abort(); }
            };
        }).pipe(
            switchMap(response => {
                const total = Number(/\/(\d+)$/.exec(response.headers.get('Content-Range') ?? '')?.[1]);
                if (response.status !== 206 || total !== size) {
                    void response.body?.cancel();
                    throw new SourceChangedError();
                }
                return readToBlob(response.body);
            }),
            map(part => {
                if (part.size !== span.end - span.start) { throw new SourceChangedError(); }
                return part;
            }),
            catchError(error => throwError(() => error instanceof TypeError
                ? new DiskFailure('EIO', 'This file could not be read.') : error)),
            this.explain(), outsideZoneToSubscriber(this.zone));
    }

    /** No ETag: nothing is saved back in this build. */
    readFile(scope: ConnectionScope, id: string): Observable<StoredFile> {
        return defer(() => this.fetched(scope, diskId(id))).pipe(
            switchMap(response => from(response.arrayBuffer())),
            map(buffer => ({ bytes: new Uint8Array(buffer) })),
            this.explain(), this.perObject());
    }

    relativeRoot(_scope: ConnectionScope): string {
        return '';
    }

    getProperties(scope: ConnectionScope, id: string): Observable<ObjectMetadata> {
        return defer(() => from(this.disk.stat(scope.rootId, diskId(id).replace(/\/$/, '')))).pipe(
            map(entry => {
                if (!entry) { throw new DiskFailure('ENOENT', ''); }
                return readOnlyProperties([
                    ['Size', entry.kind === 'file' ? entry.size : undefined],
                    ['Last modified', entry.modified !== undefined ? new Date(entry.modified).toUTCString() : undefined],
                    ['Link', entry.link ? 'Yes' : undefined],
                ]);
            }),
            this.explain(), this.perObject());
    }

    // ── Writes come with the main process's write half ─────────────────────────────────
    createFolder(_scope: ConnectionScope, _parentId: string, _name: string): Observable<S3Object> {
        return this.refuse('createFolder');
    }

    delete(_scope: ConnectionScope, _id: string): Observable<unknown> {
        return this.refuse('delete');
    }

    deletePrefix(_scope: ConnectionScope, _id: string): Observable<unknown> {
        return this.refuse('deletePrefix');
    }

    copy(): Observable<FileCopiedMoved> {
        return this.refuse('copy');
    }

    upload(): Observable<UploadOutcome> {
        return this.refuse('upload');
    }

    writeFile(): Observable<WrittenFile> {
        return this.refuse('writeFile');
    }

    setProperties(): Observable<ObjectMetadata> {
        return this.refuse('setProperties');
    }

    // ── Never served ───────────────────────────────────────────────────────────────────
    share(): Observable<{ presignedLink: string }> {
        return this.refuse('share');
    }

    shareBatch(): Observable<BatchPresignResult> {
        return this.refuse('shareBatch');
    }

    listUnfinishedUploads(): Observable<UnfinishedUpload[]> {
        return this.refuse('listUnfinishedUploads');
    }

    measureUnfinishedUpload(): Observable<UnfinishedUploadParts> {
        return this.refuse('measureUnfinishedUpload');
    }

    abortMultipartUpload(): Observable<void> {
        return this.refuse('abortMultipartUpload');
    }

    checkExposure(): Observable<BucketExposure> {
        return this.refuse('checkExposure');
    }

    measureBucketChunk(): Observable<BucketSizeChunk> {
        return this.refuse('measureBucketChunk');
    }

    readBucketMetrics(): Observable<BucketMetrics> {
        return this.refuse('readBucketMetrics');
    }

    releaseBatch(_batchId: string): void {
    }

    releaseAll(): void {
    }

    /** Main already answered folders alone where they were asked for. */
    private listing(scope: ConnectionScope, parentId: string, objects: S3Object[]): FolderListing {
        const { rows, folderPermission } = mapListing((parentId ?? '').replace(/\/+$/, ''), objects, scope);
        return { rows, folderPermission };
    }

    /** Every page of one folder, `desktop.ini` and `Thumbs.db` left out, closed on unsubscribe. */
    private drain(scope: ConnectionScope, folder: string, foldersOnly?: boolean): Observable<S3Object[]> {
        return new Observable<S3Object[]>(subscriber => {
            const abort = new AbortController();
            let cursor: string | undefined;
            (async () => {
                const rows: S3Object[] = [];
                const add = (entries: readonly DiskEntry[]) =>
                    rows.push(...rowsOf(scope, folder, entries.filter(entry => !hiddenInViews(entry.name))));
                let page = await this.disk.openPage(scope.rootId, folder, !!foldersOnly, abort.signal);
                add(page.entries);
                while (page.cursor) {
                    cursor = page.cursor;
                    page = await this.disk.nextPage(cursor, abort.signal);
                    add(page.entries);
                }
                cursor = undefined;
                return rows;
            })().then(rows => {
                subscriber.next(rows);
                subscriber.complete();
            }, error => subscriber.error(explained(error)));
            return () => {
                abort.abort();
                if (cursor) this.disk.closePage(cursor).catch(() => undefined);
            };
        }).pipe(this.perObject());
    }

    private viewerUrl(scope: ConnectionScope, id: string): Observable<string> {
        return defer(() => from(this.disk.token(scope.rootId, diskId(id), 'viewer')))
            .pipe(this.explain(), this.perObject());
    }

    /** A one-fetch token, and its answer, which must be the file. */
    private fetched(scope: ConnectionScope, key: string, range?: string, signal?: AbortSignal): Observable<Response> {
        return from((async () => {
            const url = await this.disk.token(scope.rootId, key, 'fetch');
            // Aborted before the fetch: the token stays unspent, and main drops the oldest past its cap.
            const response = await fetch(url, { headers: range ? { Range: range } : undefined, signal });
            if (response.status === 416) {
                // A range past the end of an empty file: there are no bytes to read.
                return new Response(new Blob([]));
            }
            if (!response.ok) {
                throw new DiskFailure(FAILED_READ[response.status] ?? 'EIO', 'This file could not be read.');
            }
            return response;
        })());
    }

    private ask<T>(call: () => Promise<T>): Observable<T> {
        return defer(() => from(call())).pipe(this.explain(), this.perObject());
    }

    private explain<T>(): MonoTypeOperatorFunction<T> {
        return catchError(error => throwError(() => explained(error)));
    }

    private refuse<T>(operation: string): Observable<T> {
        return throwError(() => new UnsupportedByConnector(operation, 'disk'));
    }
}

