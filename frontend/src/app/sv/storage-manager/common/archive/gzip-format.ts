import { ArchiveEntry, ArchiveError } from './archive-index';
import { loneFileName } from './archive-path';

/**
 * A lone gzip file (RFC 1952), holding the one file it compresses. It opens as that file
 * (`S3Connector.viewAs`); listing it as a folder, which only a path saved before that remains to
 * reach, reads the header, for the time, and the last four bytes, for the size.
 *
 * The file is always named after the archive, as `gunzip` names what it writes: the name a header
 * may store is ignored, so the listing, a body the browser already decoded and "View" all agree.
 */

export const GZIP_HEADER_LENGTH = 10;
export const GZIP_TRAILER_LENGTH = 4;

const NOT_GZIP = 'This file is not gzip-compressed, or it is damaged.';

/** Whether bytes start with the gzip magic. */
export function isGzip(head: Uint8Array): boolean {
    return head.length >= 2 && head[0] === 0x1f && head[1] === 0x8b;
}

/** The modification time the header carries, when it carries one. */
export function gzipModified(head: Uint8Array): string | undefined {
    if (head.length < GZIP_HEADER_LENGTH || !isGzip(head) || head[2] !== 8) {
        throw new ArchiveError(NOT_GZIP);
    }
    const mtime = (head[4] | head[5] << 8 | head[6] << 16 | head[7] << 24) >>> 0;
    return mtime ? new Date(mtime * 1000).toISOString() : undefined;
}

/** The uncompressed size, which the trailer holds modulo 2^32: exact below 4 GiB. */
export function gzipSize(trailer: Uint8Array): number {
    if (trailer.length < GZIP_TRAILER_LENGTH) {
        throw new ArchiveError(NOT_GZIP);
    }
    const t = trailer.subarray(trailer.length - GZIP_TRAILER_LENGTH);
    return (t[0] | t[1] << 8 | t[2] << 16 | t[3] << 24) >>> 0;
}


/** The one entry, from the header and trailer of a body that is still gzip. */
export function gzipEntry(head: Uint8Array, trailer: Uint8Array, archiveName: string): ArchiveEntry {
    return {
        path: loneFileName(archiveName),
        isFolder: false,
        size: gzipSize(trailer),
        lastModified: gzipModified(head),
    };
}
