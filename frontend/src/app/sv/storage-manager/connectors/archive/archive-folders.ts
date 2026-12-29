import { NgZone } from '@angular/core';
import { catchError, defer, firstValueFrom, map, Observable, of, switchMap, throwError } from 'rxjs';
import mime from 'mime';
import { callInsideZone, outsideZone } from '../../../../utils/zone';
import { ConnectionScope } from '../../common/connection-scope';
import { ExplorerItem } from '../../common/explorer-item';
import { getFileNameFromPath } from '../../common/key-path';
import { readHeadToBlob, readToBlob } from '../../common/read-to-blob';
import {
    ArchivePath, archiveKindOf, archiveRootId, isArchivePath, isLoneFileKind,
} from '../../common/archive/archive-path';
import { ArchiveError, ArchiveIndex } from '../../common/archive/archive-index';
import { isLoneFileEntry } from '../../common/archive/lone-file';
import { ByteSpan, ObjectChanged } from '../../service/dto/byte-span';
import { ListPage } from '../../service/dto/list-page';
import { ObjectRead } from '../../service/dto/object-read';
import { S3Object } from '../../service/dto/s3-object';
import { StoredFile } from '../../service/dto/stored-file';
import { ArchiveBytes, ArchiveReaderService } from './archive-reader.service';
import {
    archiveCacheKey, ArchiveSpanReader, fileArchiveKind, readOnlyArchive, withArchiveBytes, withArchiveIndex,
} from './archive-entries';
import { archiveFile, archiveFilesUnder, archiveItem, archiveListing } from './archive-listing';

/** An archive opens as the folder of its contents; a lone .gz or .zst holds one file, so it opens as
 *  that file. One inside another archive is not browsable: its bytes are not addressable by range. */
export function archiveAsFolder(item: ExplorerItem): string | undefined {
    const kind = fileArchiveKind(item);
    return kind && !isLoneFileKind(kind) ? archiveRootId(item.id) : undefined;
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
        // An archive's root (`a.zip!/`) is no entry of its own: nothing to read the index for.
        if (path.entryPath === '') { return of(undefined); }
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
     * Reads the archive file, all of one revision: the first answer's, or the one `pin` was given.
     * Unsubscribed from any zone: each public caller adds `outsideZone` once, at the top, because
     * reading and inflating an entry is a task per network chunk. The reads are made inside, since on
     * an account connection each starts with a backend call.
     */
    private reader(scope: ConnectionScope, path: ArchivePath, pin: Pin): ArchiveSpanReader {
        return (span, signal) => firstValueFrom(
            this.read(scope, path.archiveKey, span, pin.revision).pipe(callInsideZone(this.zone)))
            .then(({ stream, etag }) => {
                pin.revision ??= etag;
                return stream.pipeThrough(new TransformStream<Uint8Array, Uint8Array>(), { signal });
            });
    }

    /** Work over the archive's index. An archive replaced since it was indexed is read again, once. */
    private withArchive<T>(scope: ConnectionScope, path: ArchivePath,
                           work: (index: ArchiveIndex, bytes: ArchiveBytes) => T | Promise<T>): Observable<T> {
        const attempt = defer(() => {
            const pin: Pin = {};
            return withArchiveIndex(this.archives, scope, path.archiveKey, archiveKindOf(path.archiveKey)!,
                this.reader(scope, path, pin), (index, bytes) => {
                    // Its offsets hold for the revision it was read from, and for no other.
                    pin.revision = index.revision;
                    return work(index, bytes);
                }, undefined, () => pin.revision);
        });
        return attempt.pipe(catchError(error => {
            if (!(error instanceof ObjectChanged)) { throw error; }
            this.archives.forget(archiveCacheKey(scope, path.archiveKey));
            return attempt;
        }));
    }

    /** One entry's uncompressed bytes. A .gz or .zst holds one file under its own name, so opening it
     *  needs no index: "View" on a .gz costs one read, not the listing's two first. */
    private entry(scope: ConnectionScope, path: ArchivePath): Observable<ReadableStream<Uint8Array>> {
        if (isLoneFileKind(archiveKindOf(path.archiveKey))) {
            if (!isLoneFileEntry(path)) {
                return throwError(() => new ArchiveError('This file is not in the archive any more.'));
            }
            return defer(() => withArchiveBytes(this.reader(scope, path, {}), bytes => this.archives.openLoneFile(bytes)));
        }
        return this.withArchive(scope, path, (index, bytes) => this.archives.open(index, archiveFile(index, path), bytes));
    }
}

/** The revision every read of one piece of work is held to, once known. */
interface Pin {
    revision?: string;
}
