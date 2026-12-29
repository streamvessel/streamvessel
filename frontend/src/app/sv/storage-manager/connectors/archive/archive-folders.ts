import { NgZone } from '@angular/core';
import { firstValueFrom, map, Observable, switchMap, throwError } from 'rxjs';
import mime from 'mime';
import { callInsideZone, outsideZone } from '../../../../utils/zone';
import { ConnectionScope } from '../../common/connection-scope';
import { ExplorerItem } from '../../common/explorer-item';
import { getFileNameFromPath } from '../../common/key-path';
import { readHeadToBlob, readToBlob } from '../../common/read-to-blob';
import {
    ARCHIVE_READ_ONLY, ArchivePath, archiveKindOf, archiveRootId, isArchivePath, isLoneFileKind,
} from '../../common/archive/archive-path';
import { ArchiveError, ArchiveIndex } from '../../common/archive/archive-index';
import { isLoneFileEntry } from '../../common/archive/lone-file';
import { ItemCapabilities } from '../capabilities';
import { ByteSpan, ObjectChanged } from '../../service/dto/byte-span';
import { ListPage } from '../../service/dto/list-page';
import { ObjectRead } from '../../service/dto/object-read';
import { S3Object } from '../../service/dto/s3-object';
import { StoredFile } from '../../service/dto/stored-file';
import { ArchiveBytes, ArchiveReaderService } from './archive-reader.service';
import { archiveFile, archiveFilesUnder, archiveItem, archiveListing } from './archive-listing';

/** What an archive's contents may do: be looked at and saved elsewhere, nothing more. */
export const ARCHIVE_ENTRY_CAPABILITIES: ItemCapabilities = Object.freeze({
    editText: false, rename: false, copy: false, move: false, delete: false, properties: false,
    // Its versions are the archive's, and nothing in it was deleted on its own.
    history: false, restore: false,
    // Nothing inside an archive has a key of its own to presign or grant.
    share: false,
    // Nothing can be put into one either: the archive is a file, and these are views of it.
    write: false,
});

/** An archive opens as the folder of its contents; a lone .gz or .zst holds one file, so it opens as
 *  that file. One inside another archive is not browsable: its bytes are not addressable by range. */
export function archiveAsFolder(item: ExplorerItem): string | undefined {
    const kind = !item.isFolder && !isArchivePath(item.id) ? archiveKindOf(item.name) : undefined;
    return kind && !isLoneFileKind(kind) ? archiveRootId(item.id) : undefined;
}

export function readOnlyArchive(message = ARCHIVE_READ_ONLY): Observable<never> {
    return throwError(() => new ArchiveError(message));
}

/** The refusal of a copy into or out of an archive, or undefined for any other copy. */
export function archiveCopyRefusal(sourceKey: string, destinationKey: string): Observable<never> | undefined {
    if (isArchivePath(destinationKey)) { return readOnlyArchive(); }
    return isArchivePath(sourceKey)
        ? readOnlyArchive('Files cannot be copied out of an archive. Download the file instead.')
        : undefined;
}

/**
 * One read of the archive, as its connector makes it. With `ifMatch`, errors with `ObjectChanged` when
 * the object is another revision by now. A connector that answers no ETag is never asked for one.
 */
export type ReadArchive = (scope: ConnectionScope, key: string, span: ByteSpan | 'whole',
                           ifMatch?: string) => Observable<ObjectRead>;

function isAbort(error: unknown): boolean {
    return (error as { name?: string })?.name === 'AbortError';
}

/** Answers a connector's calls on an id inside an archive, from the archive's own bytes. */
export class ArchiveFolders {

    constructor(private archives: ArchiveReaderService, private zone: NgZone, private read: ReadArchive) {
    }

    list(scope: ConnectionScope, path: ArchivePath, foldersOnly?: boolean): Observable<S3Object[]> {
        return this.withArchive(scope, path, index => archiveListing(scope.rootId, path, index, foldersOnly))
            .pipe(outsideZone(this.zone));
    }

    /** Every file at or below the folder, in one page: an archive is indexed whole once read. */
    filesUnder(scope: ConnectionScope, path: ArchivePath): Observable<ListPage> {
        return this.withArchive(scope, path, index => ({ files: archiveFilesUnder(scope.rootId, path, index) }))
            .pipe(outsideZone(this.zone));
    }

    item(scope: ConnectionScope, path: ArchivePath): Observable<S3Object | undefined> {
        return this.withArchive(scope, path, index => archiveItem(scope.rootId, path, index))
            .pipe(outsideZone(this.zone));
    }

    stream(scope: ConnectionScope, path: ArchivePath): Observable<ReadableStream<Uint8Array>> {
        return this.entry(scope, path).pipe(outsideZone(this.zone));
    }

    /** The bytes are extracted here, so the link is an object URL, revoked by the viewers that open
     *  it, as they already do for a device connection's. */
    mediaUrl(scope: ConnectionScope, path: ArchivePath): Observable<{ presignedLink: string }> {
        const type = mime.getType(getFileNameFromPath(path.entryPath)) ?? 'application/octet-stream';
        return this.entry(scope, path).pipe(
            switchMap(stream => readToBlob(stream)),
            map(blob => ({ presignedLink: URL.createObjectURL(blob.slice(0, blob.size, type)) })),
            outsideZone(this.zone),
        );
    }

    head(scope: ConnectionScope, path: ArchivePath, maxBytes: number): Observable<Blob> {
        return this.entry(scope, path).pipe(
            switchMap(stream => readHeadToBlob(stream, maxBytes)),
            outsideZone(this.zone),
        );
    }

    /** An archive's entry has no revision of its own, and is never written. */
    file(scope: ConnectionScope, path: ArchivePath): Observable<StoredFile> {
        return this.entry(scope, path).pipe(
            switchMap(stream => readToBlob(stream)),
            switchMap(blob => blob.arrayBuffer()),
            map(buffer => ({ bytes: new Uint8Array(buffer) })),
            outsideZone(this.zone),
        );
    }

    /**
     * Runs work over the archive's bytes, unsubscribed from any zone: each public caller adds
     * `outsideZone` once, at the top, because reading and inflating an entry is a task per network
     * chunk. The reads themselves are made inside, since on an account connection each starts with
     * a backend call.
     *
     * Unsubscribing before the work settles — leaving a folder mid-listing — stops the reads it
     * started, which for a tar is a stream of the whole archive. A stream handed out after it
     * settles belongs to its reader, which cancels it on its own.
     */
    private withBytes<T>(scope: ConnectionScope, path: ArchivePath,
                         work: (bytes: PinnedBytes, signal: AbortSignal) => T | Promise<T>): Observable<T> {
        return new Observable<T>(subscriber => {
            const abort = new AbortController();
            const bytes: PinnedBytes = Object.assign((span: ByteSpan | 'whole') => firstValueFrom(
                this.read(scope, path.archiveKey, span, bytes.revision).pipe(callInsideZone(this.zone)))
                .then(({ stream, etag }) => {
                    bytes.revision ??= etag;
                    return stream.pipeThrough(new TransformStream<Uint8Array, Uint8Array>(), { signal: abort.signal });
                }), { revision: undefined });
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
        const kind = archiveKindOf(path.archiveKey)!;
        const name = getFileNameFromPath(path.archiveKey);
        return this.withBytes(scope, path, (bytes, signal) => {
            const indexed = () => {
                bytes.revision = undefined;
                return this.archives.index(cacheKey, kind, bytes, name, () => bytes.revision);
            };
            const attempt = () => indexed()
                // The index is shared: a build another caller started, and then abandoned, fails with
                // its abort. The failed build has left the cache, so this caller builds its own.
                .catch(error => isAbort(error) && !signal.aborted ? indexed() : Promise.reject(error))
                .then(index => {
                    // Its offsets hold for the revision it was read from, and for no other.
                    bytes.revision = index.revision;
                    return work(index, bytes);
                });
            // Replaced since it was indexed: once more, from the archive as it is now.
            return attempt().catch(error => {
                if (!(error instanceof ObjectChanged) || signal.aborted) { throw error; }
                this.archives.forget(cacheKey);
                return attempt();
            });
        });
    }

    /** One entry's uncompressed bytes. A .gz or .zst holds one file under its own name, so opening it
     *  needs no index: "View" on a .gz costs one read, not the listing's two first. */
    private entry(scope: ConnectionScope, path: ArchivePath): Observable<ReadableStream<Uint8Array>> {
        if (isLoneFileKind(archiveKindOf(path.archiveKey))) {
            if (!isLoneFileEntry(path)) {
                return throwError(() => new ArchiveError('This file is not in the archive any more.'));
            }
            return this.withBytes(scope, path, bytes => this.archives.openLoneFile(bytes));
        }
        return this.withArchive(scope, path, (index, bytes) => this.archives.open(index, archiveFile(index, path), bytes));
    }
}

/** Reads that are all of one revision: the first answer's, or the one set here. */
type PinnedBytes = ArchiveBytes & { revision?: string };
