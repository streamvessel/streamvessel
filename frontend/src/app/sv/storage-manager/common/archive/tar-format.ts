import { ArchiveEntry, ArchiveError, normalizeEntryPath } from './archive-index';
import { ByteReader } from './byte-reader';

/**
 * Lists a tar stream (ustar, with the GNU long-name and pax extensions that carry names over 100
 * bytes). Tar has no index, so listing one means reading every header in it, and the data in
 * between has to stream past too; the caller bounds how much of that it is willing to read.
 */

const BLOCK = 512;
const utf8 = new TextDecoder('utf-8');

function text(header: Uint8Array, start: number, length: number): string {
    const field = header.subarray(start, start + length);
    const nul = field.indexOf(0);
    return utf8.decode(nul >= 0 ? field.subarray(0, nul) : field);
}

/** Octal, or GNU's base-256 for values that do not fit, flagged by the high bit. */
function numeric(header: Uint8Array, start: number, length: number): number {
    if (header[start] & 0x80) {
        let value = header[start] & 0x7f;
        for (let i = start + 1; i < start + length; i++) {
            value = value * 256 + header[i];
        }
        return value;
    }
    const digits = text(header, start, length).trim();
    return digits ? parseInt(digits, 8) : 0;
}

function isZeroBlock(block: Uint8Array): boolean {
    return block.every(byte => byte === 0);
}

/** The header's checksum counts its own field as eight spaces. */
function checksumMatches(header: Uint8Array): boolean {
    let sum = 0;
    for (let i = 0; i < BLOCK; i++) {
        sum += i >= 148 && i < 156 ? 0x20 : header[i];
    }
    return sum === numeric(header, 148, 8);
}

function padded(size: number): number {
    return Math.ceil(size / BLOCK) * BLOCK;
}

/** pax records are `<length> <key>=<value>\n`, the length counting the whole record in BYTES —
 *  so they are cut from the bytes, and only then decoded, or a non-ASCII value shifts every
 *  record after it. */
function paxRecords(body: Uint8Array): Map<string, string> {
    const records = new Map<string, string>();
    let p = 0;
    while (p < body.length) {
        const space = body.indexOf(0x20, p);
        if (space < 0) { break; }
        const length = parseInt(utf8.decode(body.subarray(p, space)), 10);
        if (!(length > 0) || p + length > body.length) { break; }
        const record = utf8.decode(body.subarray(space + 1, p + length - 1));
        const eq = record.indexOf('=');
        if (eq > 0) { records.set(record.slice(0, eq), record.slice(eq + 1)); }
        p += length;
    }
    return records;
}

const TRUNCATED = 'This archive is cut short: it ends partway through a file.';
const TOO_LARGE = 'This archive is too large to browse here. Download it instead.';

/**
 * Reads headers until the end-of-archive block, skipping each file's data. Links, devices and
 * the like are left out: they have no bytes of their own to show.
 *
 * @param maxBytes how far into the stream the scan may go before it gives up.
 */
export async function scanTar(reader: ByteReader, maxBytes: number): Promise<ArchiveEntry[]> {
    const entries: ArchiveEntry[] = [];
    let longName: string | undefined;
    let pax = new Map<string, string>();
    for (;;) {
        const header = await reader.read(BLOCK);
        // A stream that simply ends where a header would start is read as the end: some writers
        // leave off the closing zero blocks.
        if (!header || isZeroBlock(header)) { break; }
        if (!checksumMatches(header)) {
            throw new ArchiveError('This file is not a tar archive, or it is damaged.');
        }
        const type = String.fromCharCode(header[156] || 0x30);
        let size = numeric(header, 124, 12);
        // Checked before the data is read past, not after: one huge member would otherwise be
        // streamed in full before the limit was ever compared.
        if (reader.offset + padded(size) > maxBytes) {
            throw new ArchiveError(TOO_LARGE);
        }

        if (type === 'L' || type === 'x' || type === 'g') {
            const body = await reader.read(size);
            if (!body || !await reader.skip(padded(size) - size)) { throw new ArchiveError(TRUNCATED); }
            if (type === 'L') {
                longName = text(body, 0, body.length);
            } else if (type === 'x') {
                pax = paxRecords(body);
            }
            continue;
        }

        const prefix = text(header, 345, 155);
        const shortName = text(header, 0, 100);
        const name = pax.get('path') ?? longName ?? (prefix ? `${prefix}/${shortName}` : shortName);
        if (pax.has('size')) {
            size = Number(pax.get('size'));
            if (reader.offset + padded(size) > maxBytes) { throw new ArchiveError(TOO_LARGE); }
        }
        const mtime = pax.has('mtime') ? Number(pax.get('mtime')) : numeric(header, 136, 12);
        longName = undefined;
        pax = new Map();

        const dataOffset = reader.offset;
        if (type === '0' || type === '7' || type === '5') {
            const { path, isFolder } = normalizeEntryPath(type === '5' && !name.endsWith('/') ? name + '/' : name);
            entries.push({
                path,
                isFolder,
                size: isFolder ? 0 : size,
                lastModified: mtime ? new Date(mtime * 1000).toISOString() : undefined,
                tarOffset: isFolder ? undefined : dataOffset,
            });
        }
        if (!await reader.skip(padded(size))) { throw new ArchiveError(TRUNCATED); }
    }
    return entries;
}
