import { Injectable } from '@angular/core';
import { ByteSpan } from '../../service/dto/byte-span';
import { ArchiveKind, loneFileName } from '../../common/archive/archive-path';
import { ArchiveEntry, ArchiveError, ArchiveIndex, buildArchiveIndex } from '../../common/archive/archive-index';
import {
    LOCAL_HEADER_LENGTH, MAX_CENTRAL_DIRECTORY, METHOD_DEFLATED, ZIP64_EOCD_LENGTH, ZIP_TAIL_LENGTH,
    localDataOffset, locateCentralDirectory, parseCentralDirectory, readZip64EndRecord, unreadableReason,
} from '../../common/archive/zip-format';
import { scanTar } from '../../common/archive/tar-format';
import { ByteReader, peek, readAll } from '../../common/archive/byte-reader';
import { decodeIfCompressed } from '../../common/archive/compression';
import { GZIP_HEADER_LENGTH, GZIP_TRAILER_LENGTH, gzipEntry, isGzip } from '../../common/archive/gzip-format';

/**
 * How the reader reaches the archive's bytes. Each call is one read of the object: a span, or
 * `'whole'` for a plain GET with no Range header at all.
 *
 * The plain GET is what lets a gzip stored with `Content-Encoding: gzip` be read. The browser
 * decodes such a body and fails any ranged read of it outright
 * (e2e/specs/web/content-encoding.spec.ts), so every gzip- or zstd-wrapped format is read whole
 * and decoded only if the bytes still are gzip or zstd.
 */
export type ArchiveBytes = (span: ByteSpan | 'whole') => Promise<ReadableStream<Uint8Array>>;

/** Tar has no index, so listing one streams it end to end; past this the listing is refused. */
const MAX_TAR_SCAN = 1024 * 1024 * 1024;

/** An index is reused until it has gone this long unused. Long enough that moving between an
 *  archive's folders costs no reads, short enough that an archive replaced and opened again
 *  later is read afresh. */
const INDEX_TTL_MS = 60_000;
const INDEX_CACHE_SIZE = 4;

/** The one file a lone `.gz` or `.zst` holds, as listed when nothing is read of it. */
function loneEntry(archiveName: string): ArchiveEntry {
    return { path: loneFileName(archiveName), isFolder: false, size: undefined };
}

function emptyStream(): ReadableStream<Uint8Array> {
    return new ReadableStream({ start: controller => controller.close() });
}

/** Errors the stream unless exactly `expected` bytes went through: a truncated or corrupt entry
 *  must not download as a short file that looks complete. */
function expectLength(expected: number): TransformStream<Uint8Array, Uint8Array> {
    let seen = 0;
    return new TransformStream({
        transform: (chunk, controller) => {
            seen += chunk.length;
            controller.enqueue(chunk);
        },
        flush: controller => {
            if (seen !== expected) {
                controller.error(new ArchiveError('This file in the archive is damaged and could not be read.'));
            }
        },
    });
}

function inflateRaw(stream: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
    return stream.pipeThrough(new DecompressionStream('deflate-raw') as unknown as TransformStream<Uint8Array, Uint8Array>);
}

/**
 * Lists archives and extracts single entries from them, reading only the parts of the archive
 * each needs. Connector-agnostic: it sees an archive only as a function that reads byte ranges.
 */
@Injectable({ providedIn: 'root' })
export class ArchiveReaderService {

    private readonly cache = new Map<string, { at: number; index: Promise<ArchiveIndex> }>();

    /** `cacheKey` must name the archive uniquely across connections. `archiveName` names the file
     *  inside a `.gz` or `.zst` (`loneFileName`). `revision` is asked once the listing is read, for the
     *  revision `bytes` read it from. */
    index(cacheKey: string, kind: ArchiveKind, bytes: ArchiveBytes, archiveName = '',
          revision?: () => string | undefined): Promise<ArchiveIndex> {
        const cached = this.cache.get(cacheKey);
        if (cached && Date.now() - cached.at < INDEX_TTL_MS) {
            // Expiry counts from last use, so browsing a large tar for longer than the TTL does
            // not re-stream it on the next folder change.
            cached.at = Date.now();
            return cached.index;
        }
        const index = this.build(kind, bytes, archiveName, revision);
        // Expired indexes go now, not when four newer ones have pushed them out.
        for (const [key, entry] of this.cache) {
            if (Date.now() - entry.at >= INDEX_TTL_MS) { this.cache.delete(key); }
        }
        this.cache.delete(cacheKey);
        this.cache.set(cacheKey, { at: Date.now(), index });
        while (this.cache.size > INDEX_CACHE_SIZE) {
            this.cache.delete(this.cache.keys().next().value!);
        }
        // A failed read is not an answer worth keeping: the next attempt should try again.
        index.catch(() => {
            if (this.cache.get(cacheKey)?.index === index) { this.cache.delete(cacheKey); }
        });
        return index;
    }

    /** Drops an index that no longer describes the archive. */
    forget(cacheKey: string): void {
        this.cache.delete(cacheKey);
    }

    /** One entry's uncompressed bytes. */
    async open(index: ArchiveIndex, entry: ArchiveEntry, bytes: ArchiveBytes): Promise<ReadableStream<Uint8Array>> {
        const reason = unreadableReason(entry);
        if (reason) { throw new ArchiveError(reason); }
        switch (index.kind) {
            case 'zip': return this.openZipEntry(entry, bytes);
            case 'tar': return entry.size === 0 ? emptyStream()
                : (await bytes({ start: entry.tarOffset!, end: entry.tarOffset! + entry.size }))
                    .pipeThrough(expectLength(entry.size));
            case 'tgz':
            case 'tzst': return this.openCompressedTarEntry(entry, bytes);
            // No length check: the size came from a trailer that wraps at 4 GiB, or is unknown. gunzip
            // verifies the trailer's length and CRC itself; fzstd checks only that each frame is whole,
            // not a frame's optional checksum, so a .zst damaged inside a stored block reads as it is.
            case 'gz':
            case 'zst': return this.openLoneFile(bytes);
        }
    }

    /** The one file a `.gz` or `.zst` holds. Needs no index: there is nothing to look up. */
    openLoneFile(bytes: ArchiveBytes): Promise<ReadableStream<Uint8Array>> {
        return bytes('whole').then(decodeIfCompressed);
    }

    private build(kind: ArchiveKind, bytes: ArchiveBytes, archiveName: string,
                  revision?: () => string | undefined): Promise<ArchiveIndex> {
        const listing = kind === 'zip' ? this.listZip(bytes)
            : kind === 'gz' ? this.listGzip(bytes, archiveName)
            // zstd keeps no time, and a frame's size is optional: nothing is worth a read here.
            : kind === 'zst' ? Promise.resolve([loneEntry(archiveName)])
            : this.listTar(kind, bytes);
        return listing.then(entries => ({ ...buildArchiveIndex(kind, entries), revision: revision?.() }));
    }

    /**
     * The start of a plain GET says which case this is. Still gzip: the header dates the file and
     * the trailer, read by range, sizes it. Already decoded: the body is the file itself, and its
     * size is unknown without reading it all.
     */
    private async listGzip(bytes: ArchiveBytes, archiveName: string): Promise<ArchiveEntry[]> {
        const { head, stream } = await peek(await bytes('whole'), GZIP_HEADER_LENGTH);
        await stream.cancel();
        if (!isGzip(head)) {
            return [loneEntry(archiveName)];
        }
        const trailer = await readAll(await bytes({ suffix: GZIP_TRAILER_LENGTH }));
        return [gzipEntry(head, trailer, archiveName)];
    }

    private async listZip(bytes: ArchiveBytes): Promise<ArchiveEntry[]> {
        const tail = await readAll(await bytes({ suffix: ZIP_TAIL_LENGTH }));
        let location = locateCentralDirectory(tail);
        if (location.zip64RecordOffset !== undefined) {
            const start = location.zip64RecordOffset;
            const record = await readAll(await bytes({ start, end: start + ZIP64_EOCD_LENGTH }));
            location = { ...readZip64EndRecord(record), tailStart: location.tailStart };
        }
        const { offset, size, tailStart } = location;
        if (size > MAX_CENTRAL_DIRECTORY) {
            throw new ArchiveError('This archive lists too many files to browse here. Download it instead.');
        }
        if (size === 0) { return []; }
        // Small archives' directories are already in the tail, which saves the second read.
        const directory = offset >= tailStart && offset + size <= tailStart + tail.length
            ? tail.subarray(offset - tailStart, offset - tailStart + size)
            : await readAll(await bytes({ start: offset, end: offset + size }));
        return parseCentralDirectory(directory);
    }

    private async listTar(kind: ArchiveKind, bytes: ArchiveBytes): Promise<ArchiveEntry[]> {
        const raw = await bytes('whole');
        const reader = new ByteReader((kind === 'tar' ? raw : await decodeIfCompressed(raw)).getReader());
        try {
            return await scanTar(reader, MAX_TAR_SCAN);
        } finally {
            await reader.cancel();
        }
    }

    private async openZipEntry(entry: ArchiveEntry, bytes: ArchiveBytes): Promise<ReadableStream<Uint8Array>> {
        const { localHeaderOffset, compressedSize, method } = entry.zip!;
        const header = await readAll(await bytes({
            start: localHeaderOffset, end: localHeaderOffset + LOCAL_HEADER_LENGTH,
        }));
        const start = localDataOffset(entry, header);
        const raw = compressedSize === 0 ? emptyStream() : await bytes({ start, end: start + compressedSize });
        return (method === METHOD_DEFLATED ? inflateRaw(raw) : raw).pipeThrough(expectLength(entry.size));
    }

    private async openCompressedTarEntry(entry: ArchiveEntry, bytes: ArchiveBytes): Promise<ReadableStream<Uint8Array>> {
        const reader = new ByteReader((await decodeIfCompressed(await bytes('whole'))).getReader());
        if (!await reader.skip(entry.tarOffset!)) {
            await reader.cancel();
            throw new ArchiveError('The archive ended before this file did.');
        }
        return reader.take(entry.size);
    }
}
