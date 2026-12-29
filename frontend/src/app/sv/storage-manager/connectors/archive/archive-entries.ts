import { Observable, throwError } from 'rxjs';
import { ItemCapabilities } from '../capabilities';
import { ExplorerItem } from '../../common/explorer-item';
import { ConnectionScope } from '../../common/connection-scope';
import { ARCHIVE_READ_ONLY, ArchiveKind, archiveKindOf, isArchivePath } from '../../common/archive/archive-path';
import { ArchiveError, ArchiveIndex } from '../../common/archive/archive-index';
import type { ArchiveBytes, ArchiveReaderService } from './archive-reader.service';
import type { ByteSpan } from '../../service/dto/byte-span';
import { getFileNameFromPath } from '../../common/key-path';

/** What an archive's contents may do: be looked at and saved elsewhere, nothing more. */
export const ARCHIVE_ENTRY_CAPABILITIES: ItemCapabilities = Object.freeze({
    editText: false, rename: false, copy: false, move: false, trash: false, delete: false, properties: false,
    // Its versions are the archive's, and nothing in it was deleted on its own.
    history: false, restore: false,
    // Nothing inside an archive has a key of its own to presign or grant.
    share: false,
    // Nothing can be put into one either: the archive is a file, and these are views of it.
    write: false,
});

/** The archive format of a file in its own right, or undefined. One inside another archive is not
 *  browsable: its bytes are not addressable by range. */
export function fileArchiveKind(item: ExplorerItem): ArchiveKind | undefined {
    return !item.isFolder && !isArchivePath(item.id) ? archiveKindOf(item.name) : undefined;
}

export function readOnlyArchive(message = ARCHIVE_READ_ONLY): Observable<never> {
    return throwError(() => new ArchiveError(message));
}

/** Reads a span of an archive's file, or all of it, until `signal` aborts. */
export type ArchiveSpanReader = (span: ByteSpan | 'whole', signal: AbortSignal) => Promise<ReadableStream<Uint8Array>>;

/**
 * Work over an archive's bytes. Unsubscribing before it settles aborts the reads it started (for a
 * tar, a stream of the whole file); a stream handed out after it settles belongs to its reader.
 */
export function withArchiveBytes<T>(read: ArchiveSpanReader,
                                    work: (bytes: ArchiveBytes, signal: AbortSignal) => T | Promise<T>): Observable<T> {
    return new Observable<T>(subscriber => {
        const abort = new AbortController();
        let settled = false;
        Promise.resolve().then(() => work(span => read(span, abort.signal), abort.signal)).then(value => {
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

/** What the reader caches an archive's index under. */
export function archiveCacheKey(scope: ConnectionScope, archiveKey: string, version?: string): string {
    return JSON.stringify([scope.connectionId, scope.rootId, archiveKey, ...(version === undefined ? [] : [version])]);
}

/**
 * Work over an archive's index, read once and cached by the reader under `version` too, where the
 * caller can tell one (a local file's size and time), so a rewritten archive is read again. The index is shared: a build
 * another caller started and then abandoned fails with its abort and leaves the cache, so this
 * caller builds its own. `revision` names the one the index was read from, for a reader that pins its reads.
 */
export function withArchiveIndex<T>(archives: ArchiveReaderService, scope: ConnectionScope, archiveKey: string,
                                    kind: ArchiveKind, read: ArchiveSpanReader,
                                    work: (index: ArchiveIndex, bytes: ArchiveBytes) => T | Promise<T>,
                                    version?: string, revision?: () => string | undefined): Observable<T> {
    const cacheKey = archiveCacheKey(scope, archiveKey, version);
    const name = getFileNameFromPath(archiveKey);
    return withArchiveBytes(read, (bytes, signal) => archives.index(cacheKey, kind, bytes, name, revision)
        .catch(error => isAbort(error) && !signal.aborted
            ? archives.index(cacheKey, kind, bytes, name, revision)
            : Promise.reject(error))
        .then(index => work(index, bytes)));
}

function isAbort(error: unknown): boolean {
    return (error as { name?: string })?.name === 'AbortError';
}
