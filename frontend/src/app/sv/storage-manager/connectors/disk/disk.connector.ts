import { Injectable, NgZone } from '@angular/core';
import { catchError, defer, EMPTY, firstValueFrom, from, map, MonoTypeOperatorFunction, Observable, of, switchMap, throwError } from 'rxjs';
import { Connector, FolderListing, FolderPage, ListOptions, PageOptions, QueuedCopy } from '../connector';
import { ConnectorCapabilities, ItemCapabilities } from '../capabilities';
import { ConnectionScope } from '../../common/connection-scope';
import { ExplorerItem, parentOf } from '../../common/explorer-item';
import { S3Object } from '../../service/dto/s3-object';
import { ListPage } from '../../service/dto/list-page';
import { ObjectMetadata } from '../../service/dto/ObjectMetadata';
import { BatchPresignResult } from '../../service/dto/BatchPresignResult';
import { FileCopiedMoved } from '../../file-actions/file-copy-move/FileCopiedMoved';
import { UploadOutcome, UploadProgress } from '../upload-progress';
import { UploadingFile } from '../../service/dto/uploading-file';
import { BytesMoved } from '../../service/bytes-moved';
import { DeleteDeclinedError } from '../../service/dto/delete-summary';
import { NameTakenError } from '../../service/dto/name-taken';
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
import { DiskEntry, DiskFailure, DiskItem, DiskPage, LocalDisk, TrashOutcome } from '../../../../service/runtime/local-disk';
import { diskId, forgetPinName, hiddenInViews, isPinNameKnown, isPinRootId, rememberPinNames } from './disk-ids';
import {
    ARCHIVE_READ_ONLY, ArchivePath, archiveKindOf, archiveRootId, archiveSegmentLabel, isArchivePath,
    isLoneFileKind, splitArchivePath,
} from '../../common/archive/archive-path';
import { ArchiveError, ArchiveIndex } from '../../common/archive/archive-index';
import { ArchiveBytes, ArchiveReaderService } from '../archive/archive-reader.service';
import { archiveFile, archiveFilesUnder, archiveItem, archiveListing } from '../archive/archive-listing';
import { ARCHIVE_ENTRY_CAPABILITIES, fileArchiveKind, readOnlyArchive } from '../archive/archive-entries';
import { getFileNameFromPath } from '../../common/key-path';
import { mimeOf } from '../../common/file-types';
import { isFetchableLink, SourceLinkRefused } from '../../common/fetchable-link';

/**
 * `download` is off because a file on this computer needs no download. Delete moves to the Recycle
 * Bin (`trash`); what it will not take is deleted for good only after main's native dialog says
 * yes. A folder stays when its last file leaves (`emptyFoldersVanish` false), and a folder's
 * delete is one call that cannot stop part way (`stopFolderDelete` false).
 */
const DISK_CAPABILITIES: ConnectorCapabilities = Object.freeze({
    view: true, properties: true, copy: true,
    download: false, editText: true, move: true, delete: true, rename: true,
    trash: true, export: false, addRoot: false, restore: false, history: false,
    share: 'none', search: 'client-walk',
    write: true,
    editProperties: false,
    emptyFoldersVanish: false,
    stopFolderDelete: false,
    caseInsensitiveNames: true,
});

/** Every row, the listed folder's included: what Windows refuses fails per file, with its words. */
const STAMP: PlacePermission = 'FULL';

/** Most items one call to the Recycle Bin takes, as main accepts (`TRASH_BATCH`). */
const TRASH_BATCH = 1000;


/** What a read the disk refused says, by Node's code; anything else keeps main's own words. */
const SAID: Record<string, string> = {
    ENOENT: 'This is no longer on this computer.',
    ENOTDIR: 'This is no longer on this computer.',
    EACCES: 'Windows did not allow this.',
    EPERM: 'Windows did not allow this.',
    EBUSY: 'Another program is using this file.',
    ERESTARTED: 'The disk service restarted. Try again.',
    ENOSPC: 'There is no space left on this drive.',
    EROFS: 'This drive cannot be written to.',
    ENAMETOOLONG: 'That path is longer than Windows allows.',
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

/**
 * The disk path an id names, or a refusal. An id inside an archive (`a.zip!/x`) names no path on
 * this computer: it is answered from the archive's bytes, and nothing about it reaches main. Every
 * call but the archive-aware reads goes through here, so a write into an archive fails closed.
 */
function onDisk(id: string): string {
    if (isArchivePath(id)) { throw new ArchiveError(ARCHIVE_READ_ONLY); }
    return diskId(id);
}

function isAbort(error: unknown): boolean {
    return (error as { name?: string })?.name === 'AbortError';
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

    /** Deletes asked for in this turn, sent to the Recycle Bin together (`trashSoon`). */
    private trashQueue: { item: DiskItem; live: boolean; settle: (outcome: TrashOutcome | Error) => void }[] = [];
    /** The last `disk:trash` sent: batches go one after another, each with its dialog. */
    private trashing: Promise<unknown> = Promise.resolve();

    /** Folders a move made, by batch, and the source folders it moved, to remove once emptied. */
    private readonly batchFolders = new Map<string, { rootId: string; keys: Set<string> }>();
    private readonly movedFolders = new Set<string>();

    /** The removal of emptied folders under way: a listing waits for it, so a moved folder is not shown again. */
    private cleanup: Promise<unknown> = Promise.resolve();

    constructor(private disk: LocalDisk, private zone: NgZone, private archives: ArchiveReaderService) {
    }

    /** Each call crosses to main and back, several turns of the loop: outside the zone, once. */
    private perObject<T>(): MonoTypeOperatorFunction<T> {
        return outsideZone(this.zone);
    }

    capabilities(): ConnectorCapabilities {
        return DISK_CAPABILITIES;
    }

    itemCapabilities(item: ExplorerItem): ItemCapabilities {
        return isArchivePath(item.id) ? ARCHIVE_ENTRY_CAPABILITIES : {};
    }

    /**
     * A zip or tar opens as the folder of its contents, read from the file in place, as S3 reads
     * one (`docs/design-notes/archives.md`). A lone .gz or .zst opens as the file it holds, through
     * `withLoneFileViews`, which the registry wraps this connector in.
     */
    openAsFolder(item: ExplorerItem): string | undefined {
        const kind = fileArchiveKind(item);
        return kind && !isLoneFileKind(kind) ? archiveRootId(item.id) : undefined;
    }

    /** Home, the known folders, the drives, then the pins, whose names are remembered for the labels. */
    listRoots(_connectionId: string): Observable<string[]> {
        return this.ask(async () => {
            const [roots, pins] = await Promise.all([this.disk.roots(), this.disk.pins()]);
            rememberPinNames(pins);
            return roots;
        });
    }

    /** Main's own folder picker: the page names no path, and is told the pin's id and name. */
    pinFolder(_connectionId: string): Observable<string | undefined> {
        return this.ask(async () => {
            const pin = await this.disk.pin();
            if (pin) { rememberPinNames([pin], false); }
            return pin?.id;
        });
    }

    isPinnedRoot(rootId: string): boolean {
        return isPinRootId(rootId);
    }

    unpinRoot(_connectionId: string, rootId: string): Observable<void> {
        return this.ask(async () => {
            await this.disk.unpin(rootId);
            forgetPinName(rootId);
        });
    }

    /**
     * The folder a pane shows, watched by main (never what lies below it, never on a network drive):
     * emits in the zone, once a burst of changes made outside the app is over. Nothing inside an
     * archive is watched; its file is, by the folder that holds it.
     */
    watchFolder(scope: ConnectionScope, folderId: string): Observable<void> {
        if (isArchivePath(folderId ?? '')) { return EMPTY; }
        return new Observable<void>(subscriber => {
            let stop: (() => void) | undefined;
            let done = false;
            const folder = asFolderKey(onDisk(folderId ?? ''));
            this.disk.watch(scope.rootId, folder, () => this.zone.run(() => subscriber.next())).then(stopper => {
                if (done) { stopper(); } else { stop = stopper; }
            }, () => undefined);
            return () => {
                done = true;
                stop?.();
            };
        });
    }

    /** Emits once: the marker first, then every row, `desktop.ini` and `Thumbs.db` left out. */
    list(scope: ConnectionScope, parentId: string, opts?: ListOptions): Observable<S3Object[]> {
        const inArchive = splitArchivePath(parentId);
        if (inArchive) {
            return this.withArchive(scope, inArchive, index =>
                archiveListing(scope.rootId, inArchive, index, opts?.foldersOnly)).pipe(this.explain(), this.perObject());
        }
        const folder = asFolderKey(onDisk(parentId));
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
        // An archive is indexed whole once read, so its listing is a single page.
        if (isArchivePath(parentId)) {
            return this.listItems(scope, parentId, opts);
        }
        return defer(() => {
            const folder = asFolderKey(onDisk(parentId));
            const foldersOnly = !!opts?.foldersOnly;
            const resumed = opts?.token ? parsePageToken(opts.token) : undefined;
            const page = resumed
                ? this.disk.nextPage(resumed.cursor).catch(error => {
                    if (!(error instanceof DiskFailure) || !CURSOR_GONE.has(error.code)) throw error;
                    return this.pageAfter(scope.rootId, folder, foldersOnly, resumed.shown);
                })
                : this.cleanup.then(() => this.knowPinName(scope.rootId))
                    .then(() => this.disk.openPage(scope.rootId, folder, foldersOnly));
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
        const inArchive = splitArchivePath(id);
        if (inArchive) {
            // An archive's root (`a.zip!/`) is no entry of its own: nothing to read the index for.
            if (inArchive.entryPath === '') { return of(undefined); }
            const parent = asFolderKey(parentOf(id.replace(/\/$/, '')));
            return this.withArchive(scope, inArchive, index => {
                const row = archiveItem(scope.rootId, inArchive, index);
                return row ? this.listing(scope, parent, [row]).rows[0] : undefined;
            }).pipe(this.explain(), this.perObject());
        }
        return defer(() => {
            const bare = onDisk(id).replace(/\/$/, '');
            if (!bare) { return of(undefined); }
            const parent = asFolderKey(parentOf(bare));
            return from(this.disk.stat(scope.rootId, bare)).pipe(
                map(entry => entry ? this.listing(scope, parent, rowsOf(scope, parent, [entry])).rows[0] : undefined),
                folderOnlyFor(id));
        }).pipe(this.explain(), this.perObject());
    }

    ancestors(scope: ConnectionScope, folderId: string): Observable<ExplorerItem[]> {
        return from(this.knowPinName(scope.rootId)).pipe(
            switchMap(() => folderChain(scope, folderId, archiveSegmentLabel)));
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
        const inArchive = splitArchivePath(parentId);
        if (inArchive) {
            return this.withArchive(scope, inArchive, index => ({
                files: archiveFilesUnder(scope.rootId, inArchive, index),
            })).pipe(this.explain(), this.perObject());
        }
        return new Observable<ListPage>(subscriber => {
            let cancelled = false;
            const abort = new AbortController();
            const start = asFolderKey(onDisk(parentId ?? ''));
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
        const inArchive = splitArchivePath(id);
        if (inArchive) {
            return this.archiveEntry(scope, inArchive).pipe(this.explain(), this.perObject());
        }
        return defer(() => {
            const key = onDisk(id);
            if (key === '' || key.endsWith('/')) {
                return of(new ReadableStream({ start: controller => controller.close() }));
            }
            return this.fetched(scope, key).pipe(map(response => response.body));
        }).pipe(this.explain());
    }

    /** A viewer token, which answers Range, so a video seeks without reading the whole file. */
    mediaUrl(scope: ConnectionScope, id: string): Observable<{ presignedLink: string }> {
        const inArchive = splitArchivePath(id);
        if (inArchive) {
            // Extracted here, so the link is an object URL, which the viewers that open it revoke.
            return this.archiveEntry(scope, inArchive).pipe(
                switchMap(stream => readToBlob(stream)),
                map(blob => ({ presignedLink: URL.createObjectURL(blob.slice(0, blob.size, mimeOf(undefined, inArchive.entryPath))) })),
                this.explain(), this.perObject());
        }
        return this.viewerUrl(scope, id).pipe(map(presignedLink => ({ presignedLink })));
    }

    /** Undefined inside an archive: its entries are extracted here and have no token of their own. */
    streamingUrl(scope: ConnectionScope, id: string): Observable<string | undefined> {
        return isArchivePath(id) ? of(undefined) : this.viewerUrl(scope, id);
    }

    readHead(scope: ConnectionScope, id: string, maxBytes: number): Observable<Blob> {
        const inArchive = splitArchivePath(id);
        if (inArchive) {
            return this.archiveEntry(scope, inArchive).pipe(
                switchMap(stream => readHeadToBlob(stream, maxBytes)), this.explain(), this.perObject());
        }
        return defer(() => this.fetched(scope, onDisk(id), maxBytes > 0 ? `bytes=0-${maxBytes - 1}` : undefined)).pipe(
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
        // An entry's bytes are the archive's, compressed: a copy reads it whole (`downloadStream`).
        if (isArchivePath(id)) { return readOnlyArchive('A file inside an archive cannot be read in parts.'); }
        return new Observable<Response>(subscriber => {
            const abort = new AbortController();
            let answered = false;
            const asking = this.fetched(scope, onDisk(id), rangeHeader(span), abort.signal)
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

    /** No ETag: a save replaces the file whatever changed it since (`writeFile`). */
    readFile(scope: ConnectionScope, id: string): Observable<StoredFile> {
        const inArchive = splitArchivePath(id);
        if (inArchive) {
            return this.archiveEntry(scope, inArchive).pipe(
                switchMap(stream => readToBlob(stream)),
                switchMap(blob => blob.arrayBuffer()),
                map(buffer => ({ bytes: new Uint8Array(buffer) })),
                this.explain(), this.perObject());
        }
        return defer(() => this.fetched(scope, onDisk(id))).pipe(
            switchMap(response => from(response.arrayBuffer())),
            map(buffer => ({ bytes: new Uint8Array(buffer) })),
            this.explain(), this.perObject());
    }

    relativeRoot(_scope: ConnectionScope): string {
        return '';
    }

    getProperties(scope: ConnectionScope, id: string): Observable<ObjectMetadata> {
        return defer(() => from(this.disk.stat(scope.rootId, onDisk(id).replace(/\/$/, '')))).pipe(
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

    // ── Writes, through main and the disk process ─────────────────────────────────────
    createFolder(scope: ConnectionScope, parentId: string, name: string): Observable<S3Object> {
        return defer(() => {
            const key = asFolderKey(asFolderKey(onDisk(parentId ?? '')) + name);
            return from(this.disk.mkdir(scope.rootId, key)).pipe(map(() => this.writtenRow(scope, key, 0)));
        }).pipe(this.explain(), this.perObject());
    }

    /** To the Recycle Bin, with every other delete asked for in this turn. */
    delete(scope: ConnectionScope, id: string): Observable<unknown> {
        if (isArchivePath(id)) { return readOnlyArchive(); }
        return this.trashed(scope, onDisk(id));
    }

    /** One call: the folder goes to the Recycle Bin whole, or is kept whole. */
    deletePrefix(scope: ConnectionScope, id: string): Observable<unknown> {
        if (isArchivePath(id)) { return readOnlyArchive(); }
        return this.trashed(scope, asFolderKey(onDisk(id)));
    }

    rename(scope: ConnectionScope, id: string, newName: string): Observable<unknown> {
        return defer(() => from(this.disk.rename(scope.rootId, onDisk(id), newName))).pipe(
            catchError(error => throwError(() =>
                error instanceof DiskFailure && error.code === 'EEXIST' ? new NameTakenError(newName) : error)),
            this.explain(), this.perObject());
    }

    /** One rename in the disk process, where the folder can move whole (`LocalDisk.moveFolder`). */
    moveFolder(source: ConnectionScope, id: string, destination: ConnectionScope, destinationId: string): Observable<boolean> {
        return defer(() => from(this.disk.moveFolder(source.rootId, asFolderKey(onDisk(id)),
            destination.rootId, asFolderKey(onDisk(destinationId))))).pipe(this.explain(), this.perObject());
    }

    /**
     * Notes the folders of a batch, so that once a move of them is done (`releaseBatch`) the source
     * folders it emptied are removed. A folder's own `<name>/` entry comes through `copy` too.
     */
    copiesQueued(scope: ConnectionScope, _destination: ConnectionScope, batchId: string, copies: readonly QueuedCopy[]): void {
        const folders = copies.filter(copy => copy.sourceKey.endsWith('/') && !isArchivePath(copy.sourceKey));
        if (!folders.length) return;
        const held = this.batchFolders.get(batchId) ?? { rootId: scope.rootId, keys: new Set<string>() };
        folders.forEach(copy => held.keys.add(onDisk(copy.sourceKey)));
        this.batchFolders.set(batchId, held);
    }

    /**
     * Within This PC: the disk process copies or moves the file itself (a move on one drive is a
     * rename). A folder's entry makes the folder; a moved folder is removed once the batch has
     * emptied it (`releaseBatch`), never here, where its files may still be on their way.
     */
    copy(scope: ConnectionScope, sourceObject: S3Object, _destinationRootId: string, destinationId: string,
         deleteAfterCopy: boolean, destinationScope?: ConnectionScope, onProgress?: BytesMoved): Observable<FileCopiedMoved> {
        if (isArchivePath(destinationId)) { return readOnlyArchive(); }
        if (isArchivePath(sourceObject.key)) {
            return readOnlyArchive('Files cannot be copied out of an archive. Download the file instead.');
        }
        const destination = destinationScope ?? scope;
        const sourceKey = onDisk(sourceObject.key);
        const to = onDisk(destinationId);
        if (sourceKey === to && destination.rootId === scope.rootId) {
            return of({ sourceObject, destinationObject: sourceObject, moved: false, skipped: true } as FileCopiedMoved);
        }
        return defer(() => {
            if (sourceKey.endsWith('/')) {
                // Noted once the folder stands at the destination: a folder that could not be made
                // there keeps its source, empty or not.
                return from(this.disk.mkdir(destination.rootId, asFolderKey(to))).pipe(map(() => {
                    if (deleteAfterCopy) this.movedFolders.add(this.folderRef(scope.rootId, sourceKey));
                    return 0;
                }));
            }
            // Stop reaches the disk process: a stopped move leaves the file where it was.
            return this.abortable(signal => this.disk.copy(scope.rootId, sourceKey, destination.rootId, to, deleteAfterCopy, onProgress, signal))
                .pipe(map(({ size }) => size));
        }).pipe(
            map(size => ({
                sourceObject,
                destinationObject: this.writtenRow(destination, to, size),
                moved: deleteAfterCopy && !sourceKey.endsWith('/'),
            })),
            this.explain(), outsideZoneToSubscriber(this.zone));
    }

    /** Main's word for where Delete goes here: the Recycle Bin on Windows, the Trash elsewhere. */
    get trashName(): string | undefined {
        return this.disk.trashName;
    }

    /** Asked before a delete shows Undo: the bin's check, as the delete itself will run it. */
    trashTakes(scope: ConnectionScope, ids: readonly string[]): Observable<boolean[]> {
        if (ids.some(isArchivePath)) { return readOnlyArchive(); }
        const items = ids.map(id => ({ rootId: scope.rootId, path: onDisk(id) }));
        const batches: Promise<boolean[]>[] = [];
        for (let at = 0; at < items.length; at += TRASH_BATCH) batches.push(this.disk.trashable(items.slice(at, at + TRASH_BATCH)));
        return defer(() => from(Promise.all(batches).then(answers => answers.flat()))).pipe(this.explain());
    }

    /** Two roots of This PC can name one place: Documents lies under Home, Home under drive C. */
    holds(outer: ConnectionScope, outerId: string, inner: ConnectionScope, innerId: string): Observable<boolean> {
        return defer(() => from(this.disk.holds(outer.rootId, asFolderKey(onDisk(outerId)), inner.rootId, onDisk(innerId))))
            .pipe(this.explain());
    }

    /**
     * A link the disk process fetches and writes, marked as downloaded, so no byte of it passes the
     * page: S3 to This PC (`FileCopyMoveService.relay`). A folder's entry makes the folder.
     */
    saveFromUrl(scope: ConnectionScope, id: string, url: string, onProgress?: BytesMoved): Observable<number> {
        return defer(() => {
            const key = onDisk(id);
            if (key.endsWith('/')) return from(this.disk.mkdir(scope.rootId, key)).pipe(map(() => 0));
            if (!isFetchableLink(url)) throw new DiskFailure('EINVAL', 'Only an http or https link can be saved.');
            return this.abortable(signal => this.disk.saveUrl(url, scope.rootId, key, onProgress, signal)).pipe(map(({ size }) => size));
        }).pipe(
            catchError(error => throwError(() => error instanceof DiskFailure && error.code === 'EFETCH'
                ? new SourceLinkRefused(error.message) : error)),
            this.explain(), outsideZoneToSubscriber(this.zone));
    }

    /**
     * A picked or dropped file, by its path where the preload can name one, so its bytes never pass
     * the page; otherwise (a relay from another connector, a file made in the page) its bytes,
     * marked as downloaded. A key ending in `/` is a folder.
     */
    upload(scope: ConnectionScope, file: UploadingFile, onProgress?: UploadProgress): Observable<UploadOutcome> {
        if (isArchivePath(file.key)) { return readOnlyArchive(); }
        const body = file.fileHandle.file;
        const key = onDisk(file.key);
        const total = body.size;
        const report = (loaded: number) => onProgress?.(loaded, total);
        return this.abortable<unknown>(signal => {
            report(0);
            if (key.endsWith('/')) return this.disk.mkdir(scope.rootId, key);
            return this.disk.isOnDisk(body)
                ? this.disk.copyFromFile(body, scope.rootId, key, report, signal)
                : this.disk.writeBlob(scope.rootId, key, body, true, report, signal);
        }).pipe(
            map((): UploadOutcome => {
                report(total);
                return { status: 'completed', loaded: total, total, uploadingFile: file };
            }),
            this.explain(), outsideZoneToSubscriber(this.zone));
    }

    /** The editor's Save: the whole file, replaced at once; any downloaded-file mark it had stays. */
    writeFile(scope: ConnectionScope, id: string, body: Blob, _ext?: string): Observable<WrittenFile> {
        if (isArchivePath(id)) { return readOnlyArchive(); }
        const key = onDisk(id);
        return defer(() => from(body.arrayBuffer())).pipe(
            switchMap(buffer => from(this.disk.writeBytes(scope.rootId, key, new Uint8Array(buffer), false))),
            map(({ size }) => this.writtenRow(scope, key, size) as WrittenFile),
            this.explain(), this.perObject());
    }

    /** Shows the item in Explorer; for a file inside an archive, the archive. */
    showInFolder(scope: ConnectionScope, id: string): Observable<void> {
        return this.ask(() => this.disk.showInFolder(scope.rootId, onDisk(splitArchivePath(id)?.archiveKey ?? id)));
    }

    /**
     * Hands a drag of these rows to the OS (main finds their paths), so another program can take
     * them; a drop back into the app arrives as the OS's files, a copy. Rows inside an archive have
     * no path of their own, so a drag holding one stays the page's own, and a place itself (a root
     * folder) is never dragged out.
     */
    dragOut(scope: ConnectionScope, items: readonly ExplorerItem[]): boolean {
        if (items.length === 0 || items.some(item => isArchivePath(item.id) || onDisk(item.id) === '')) {
            return false;
        }
        return this.disk.dragOut(items.map(item => ({ rootId: scope.rootId, path: onDisk(item.id) })));
    }

    /** Opens the item with its default program; main asks first for anything that could run. */
    openWithDefault(scope: ConnectionScope, id: string): Observable<boolean> {
        return this.ask(() => this.disk.openWithDefault(scope.rootId, onDisk(id)));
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

    /**
     * The batch is done: the source folders a move of it emptied are removed, deepest first. One
     * that still holds anything (a file skipped or failed) stays. Listings wait for this.
     */
    releaseBatch(batchId: string): void {
        const held = this.batchFolders.get(batchId);
        this.batchFolders.delete(batchId);
        if (!held) return;
        const moved = [...held.keys].filter(key => this.movedFolders.delete(this.folderRef(held.rootId, key)));
        if (!moved.length) return;
        const removing = this.disk.removeEmptied(held.rootId, moved).catch(() => undefined);
        this.cleanup = Promise.all([this.cleanup, removing]);
    }

    /**
     * Holds nothing per panel: a batch's folders are released by the copy that made it, as it
     * finishes or is stopped (`releaseBatch`). An upload panel closing during a move within This PC
     * must not drop that move's folders, or the source folders it empties would stay.
     */
    releaseAll(): void {
    }

    /** The read of the pins' names under way, shared by the calls that wait for it. */
    private pinNamesRead?: Promise<void>;

    /**
     * A pin's name, read from main before a pane on it is first labelled: a pane restored on a pin
     * lists it before any root listing has told the page what the pins are called. Nothing for any
     * other root, or a pin whose name is known; a failed read leaves the label as "Pinned folder".
     */
    private knowPinName(rootId: string): Promise<void> {
        if (!isPinRootId(rootId) || isPinNameKnown(rootId)) { return Promise.resolve(); }
        this.pinNamesRead ??= this.disk.pins()
            .then(pins => rememberPinNames(pins, false), () => undefined)
            .finally(() => { this.pinNamesRead = undefined; });
        return this.pinNamesRead;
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
                await this.cleanup;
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
        return defer(() => from(this.disk.token(scope.rootId, onDisk(id), 'viewer')))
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

    private folderRef(rootId: string, key: string): string {
        return `${rootId}:${key}`;
    }

    private writtenRow(scope: ConnectionScope, key: string, size: number): S3Object {
        return { bucket: scope.rootId, key, size, lastModified: new Date().toISOString(), permission: STAMP };
    }

    /**
     * One item's delete, sent with every other asked for in this turn: main checks a batch against
     * the Recycle Bin at once and asks about what it will not take in one native dialog. Kept is a
     * failure, with main's reason.
     */
    private trashed(scope: ConnectionScope, path: string): Observable<unknown> {
        return new Observable<unknown>(subscriber => {
            const entry = {
                item: { rootId: scope.rootId, path },
                live: true,
                settle: (outcome: TrashOutcome | Error) => {
                    if (!entry.live) return;
                    if (outcome instanceof Error) subscriber.error(explained(outcome));
                    else if (outcome.outcome === 'kept' && outcome.declined) subscriber.error(new DeleteDeclinedError(outcome.reason));
                    else if (outcome.outcome === 'kept') subscriber.error(userFacing(new DiskFailure('EKEPT', outcome.reason)));
                    else {
                        subscriber.next(outcome);
                        subscriber.complete();
                    }
                },
            };
            this.trashQueue.push(entry);
            if (this.trashQueue.length === 1) queueMicrotask(() => this.flushTrash());
            // Stopped before it was sent, it is never sent. Once sent, it runs to its end: main may
            // already be showing its dialog.
            return () => { entry.live = false; };
        }).pipe(this.perObject());
    }

    private flushTrash(): void {
        const queued = this.trashQueue.filter(entry => entry.live);
        this.trashQueue = [];
        for (let at = 0; at < queued.length; at += TRASH_BATCH) {
            const batch = queued.slice(at, at + TRASH_BATCH);
            // One after another: a delete of thousands asks about each batch's leftovers in turn,
            // never in several dialogs at once. An item stopped while it waited is left out.
            this.trashing = this.trashing.then(async () => {
                const live = batch.filter(entry => entry.live);
                if (!live.length) return;
                try {
                    const outcomes = await this.disk.trash(live.map(entry => entry.item));
                    live.forEach((entry, i) => entry.settle(outcomes[i] ?? new DiskFailure('EIO', 'The disk service did not answer.')));
                } catch (error) {
                    live.forEach(entry => entry.settle(error instanceof Error ? error : new Error(String(error))));
                }
            });
        }
    }

    /**
     * Runs work over the archive's bytes, read through one-fetch tokens: a span with a Range
     * header, `'whole'` with none. Main serves only the archive file itself, so nothing inside it
     * is ever named to main. Unsubscribing before the work settles (leaving a folder mid-listing)
     * aborts the reads it started; a stream handed out after it settles belongs to its reader.
     */
    private withBytes<T>(scope: ConnectionScope, path: ArchivePath,
                         work: (bytes: ArchiveBytes, signal: AbortSignal) => T | Promise<T>): Observable<T> {
        return new Observable<T>(subscriber => {
            const abort = new AbortController();
            const key = onDisk(path.archiveKey);
            const bytes: ArchiveBytes = span => firstValueFrom(
                this.fetched(scope, key, span === 'whole' ? undefined : rangeHeader(span), abort.signal))
                .then(response => {
                    // A 200 to a ranged read would be the whole file read as the span: never mixed in.
                    if (span !== 'whole' && response.status !== 206 && response.body) {
                        void response.body.cancel();
                        throw new DiskFailure('EIO', 'This file could not be read.');
                    }
                    return response.body ?? new ReadableStream<Uint8Array>({ start: controller => controller.close() });
                });
            let settled = false;
            Promise.resolve().then(() => work(bytes, abort.signal)).then(value => {
                settled = true;
                subscriber.next(value);
                subscriber.complete();
            }, error => {
                settled = true;
                subscriber.error(error);
            });
            return () => {
                if (!settled) { abort.abort(); }
            };
        });
    }

    /** Work over the archive's index, read once and cached by the reader. */
    private withArchive<T>(scope: ConnectionScope, path: ArchivePath,
                           work: (index: ArchiveIndex, bytes: ArchiveBytes) => T | Promise<T>): Observable<T> {
        const cacheKey = JSON.stringify([scope.connectionId, scope.rootId, path.archiveKey]);
        const kind = archiveKindOf(path.archiveKey);
        if (!kind) { return readOnlyArchive('This is not an archive.'); }
        const name = getFileNameFromPath(path.archiveKey);
        return this.withBytes(scope, path, (bytes, signal) => this.archives
            .index(cacheKey, kind, bytes, name)
            // The index is shared: a build another caller started, and then abandoned, fails with
            // its abort. The failed build has left the cache, so this caller builds its own.
            .catch(error => isAbort(error) && !signal.aborted
                ? this.archives.index(cacheKey, kind, bytes, name)
                : Promise.reject(error))
            .then(index => work(index, bytes)));
    }

    /** One entry's uncompressed bytes. */
    private archiveEntry(scope: ConnectionScope, path: ArchivePath): Observable<ReadableStream<Uint8Array>> {
        return this.withArchive(scope, path, (index, bytes) => this.archives.open(index, archiveFile(index, path), bytes));
    }

    /** A call the disk process gives up on when the subscriber leaves. */
    private abortable<T>(call: (signal: AbortSignal) => Promise<T>): Observable<T> {
        return new Observable<T>(subscriber => {
            const abort = new AbortController();
            call(abort.signal).then(value => {
                subscriber.next(value);
                subscriber.complete();
            }, error => subscriber.error(error));
            return () => abort.abort();
        });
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

