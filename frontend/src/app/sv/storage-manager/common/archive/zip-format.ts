import { ArchiveEntry, ArchiveError, normalizeEntryPath } from './archive-index';

/**
 * The parts of the zip format (APPNOTE.TXT) needed to list an archive and find an entry's bytes
 * without reading the rest of it. Everything here is pure, so the byte fetching stays with the
 * caller: a listing costs one read of the archive's tail, and usually a second of its central
 * directory; an entry costs a read of its local header and one of its data.
 */

const EOCD_SIGNATURE = 0x06054b50;
const ZIP64_LOCATOR_SIGNATURE = 0x07064b50;
const ZIP64_EOCD_SIGNATURE = 0x06064b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;

const EOCD_LENGTH = 22;
const ZIP64_LOCATOR_LENGTH = 20;
export const ZIP64_EOCD_LENGTH = 56;
export const LOCAL_HEADER_LENGTH = 30;
const MAX_COMMENT = 0xffff;

/** How much of the tail to read so the end record is in it whatever the comment's length. */
export const ZIP_TAIL_LENGTH = EOCD_LENGTH + MAX_COMMENT + ZIP64_LOCATOR_LENGTH + ZIP64_EOCD_LENGTH;

/** A central directory past this is refused rather than read into memory: some 500,000 entries. */
export const MAX_CENTRAL_DIRECTORY = 64 * 1024 * 1024;

const NOT_A_ZIP = 'This file is not a zip archive, or it is damaged.';

const METHOD_STORED = 0;
export const METHOD_DEFLATED = 8;
const FLAG_ENCRYPTED = 0x1;
const FLAG_UTF8 = 0x800;

function view(bytes: Uint8Array): DataView {
    return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/** Exact below 2^53, which covers any object S3 can hold. */
function uint64(data: DataView, at: number): number {
    return data.getUint32(at, true) + data.getUint32(at + 4, true) * 0x100000000;
}

/** Where the central directory is, read off the archive's end records. */
export interface CentralDirectoryLocation {
    offset: number;
    size: number;
    entries: number;
    /** Absolute offset of `tail[0]`, so a central directory inside the tail needs no second read. */
    tailStart: number;
    /** Set when the zip64 end record was not inside the tail: read it from here, then call
     *  `readZip64EndRecord`. */
    zip64RecordOffset?: number;
}

/**
 * Finds the end of central directory record in the last bytes of an archive. The tail comes from
 * a suffix read, so its absolute position is not known up front; it is recovered from the record
 * itself, because the end records sit immediately after the central directory they describe. An
 * archive with bytes prepended (a self-extractor) breaks that. When its directory has to be read
 * separately, the signature check refuses it; when the directory is inside the tail it lists, and
 * its entries then fail to open as damaged rather than being misread.
 */
export function locateCentralDirectory(tail: Uint8Array): CentralDirectoryLocation {
    const data = view(tail);
    const lowest = Math.max(0, tail.length - EOCD_LENGTH - MAX_COMMENT);
    let at = -1;
    for (let i = tail.length - EOCD_LENGTH; i >= lowest; i--) {
        if (data.getUint32(i, true) === EOCD_SIGNATURE
            && i + EOCD_LENGTH + data.getUint16(i + 20, true) <= tail.length) {
            at = i;
            break;
        }
    }
    if (at < 0) {
        throw new ArchiveError(NOT_A_ZIP);
    }
    if (data.getUint16(at + 4, true) !== data.getUint16(at + 6, true)) {
        throw new ArchiveError('Archives split across several files cannot be opened.');
    }
    const entries = data.getUint16(at + 10, true);
    const size = data.getUint32(at + 12, true);
    const offset = data.getUint32(at + 16, true);

    const locator = at - ZIP64_LOCATOR_LENGTH;
    if (locator >= 0 && data.getUint32(locator, true) === ZIP64_LOCATOR_SIGNATURE) {
        const recordOffset = uint64(data, locator + 8);
        // The record sits directly before its locator; no archiver writes the optional
        // extensible data that would put space between them.
        const tailStart = recordOffset + ZIP64_EOCD_LENGTH - locator;
        const inTail = locator - ZIP64_EOCD_LENGTH;
        if (inTail >= 0 && data.getUint32(inTail, true) === ZIP64_EOCD_SIGNATURE) {
            return { ...readZip64EndRecord(tail.subarray(inTail, locator)), tailStart };
        }
        return { offset, size, entries, tailStart, zip64RecordOffset: recordOffset };
    }
    return { offset, size, entries, tailStart: offset + size - at };
}

/** The zip64 end record's answer, for archives over 4 GiB or 65,535 entries. */
export function readZip64EndRecord(record: Uint8Array): Omit<CentralDirectoryLocation, 'tailStart'> {
    const data = view(record);
    if (record.length < ZIP64_EOCD_LENGTH || data.getUint32(0, true) !== ZIP64_EOCD_SIGNATURE) {
        throw new ArchiveError(NOT_A_ZIP);
    }
    return { entries: uint64(data, 32), size: uint64(data, 40), offset: uint64(data, 48) };
}

const utf8 = new TextDecoder('utf-8');
const strictUtf8 = new TextDecoder('utf-8', { fatal: true });
// The spec's legacy encoding is CP437, which TextDecoder does not offer. Names that are not
// UTF-8 are nearly always ASCII, where the two agree, so the nearest single-byte decoder serves.
const legacy = new TextDecoder('windows-1252');

function decodeName(bytes: Uint8Array, flags: number): string {
    if (flags & FLAG_UTF8) { return utf8.decode(bytes); }
    try {
        return strictUtf8.decode(bytes);
    } catch {
        return legacy.decode(bytes);
    }
}

/** DOS time is local time with two-second resolution and no zone. */
function dosDate(date: number, time: number): string | undefined {
    if (date === 0) { return undefined; }
    const d = new Date(
        ((date >> 9) & 0x7f) + 1980, ((date >> 5) & 0xf) - 1, date & 0x1f,
        (time >> 11) & 0x1f, (time >> 5) & 0x3f, (time & 0x1f) * 2);
    return isNaN(d.getTime()) ? undefined : d.toISOString();
}

/**
 * Lists a central directory. The zip64 extra field replaces whichever of the three sizes and
 * offsets were saturated, in that fixed order; the extended-timestamp field, when present, is a
 * real UTC time and beats the DOS one.
 */
export function parseCentralDirectory(directory: Uint8Array): ArchiveEntry[] {
    const data = view(directory);
    const entries: ArchiveEntry[] = [];
    let p = 0;
    while (p + 46 <= directory.length && data.getUint32(p, true) === CENTRAL_SIGNATURE) {
        const flags = data.getUint16(p + 8, true);
        const method = data.getUint16(p + 10, true);
        const time = data.getUint16(p + 12, true);
        const date = data.getUint16(p + 14, true);
        let compressedSize = data.getUint32(p + 20, true);
        let size = data.getUint32(p + 24, true);
        const nameLength = data.getUint16(p + 28, true);
        const extraLength = data.getUint16(p + 30, true);
        const commentLength = data.getUint16(p + 32, true);
        let localHeaderOffset = data.getUint32(p + 42, true);
        const nameStart = p + 46;
        const extraStart = nameStart + nameLength;
        const end = extraStart + extraLength + commentLength;
        if (end > directory.length) { break; }

        let name = decodeName(directory.subarray(nameStart, extraStart), flags);
        let lastModified = dosDate(date, time);
        for (let x = extraStart; x + 4 <= extraStart + extraLength;) {
            const id = data.getUint16(x, true);
            const length = data.getUint16(x + 2, true);
            const body = x + 4;
            if (body + length > extraStart + extraLength) { break; }
            if (id === 0x0001) {
                let q = body;
                if (size === 0xffffffff && q + 8 <= body + length) { size = uint64(data, q); q += 8; }
                if (compressedSize === 0xffffffff && q + 8 <= body + length) { compressedSize = uint64(data, q); q += 8; }
                if (localHeaderOffset === 0xffffffff && q + 8 <= body + length) { localHeaderOffset = uint64(data, q); }
            } else if (id === 0x5455 && length >= 5 && (data.getUint8(body) & 1)) {
                lastModified = new Date(data.getInt32(body + 1, true) * 1000).toISOString();
            } else if (id === 0x7075 && length > 5 && data.getUint8(body) === 1) {
                // Info-ZIP's Unicode path: the real name, for archives whose header name is legacy.
                name = utf8.decode(directory.subarray(body + 5, body + length));
            }
            x = body + length;
        }

        const { path, isFolder } = normalizeEntryPath(name);
        entries.push({
            path,
            isFolder,
            size: isFolder ? 0 : size,
            lastModified,
            zip: { method, flags, compressedSize, localHeaderOffset },
        });
        p = end;
    }
    if (p === 0 && directory.length > 0) {
        throw new ArchiveError(NOT_A_ZIP);
    }
    return entries;
}

/** Why an entry's bytes cannot be produced, or undefined when they can. */
export function unreadableReason(entry: ArchiveEntry): string | undefined {
    const zip = entry.zip;
    if (!zip) { return undefined; }
    if (zip.flags & FLAG_ENCRYPTED) {
        return 'This file is password-protected, and encrypted archives cannot be opened here.';
    }
    if (zip.method !== METHOD_STORED && zip.method !== METHOD_DEFLATED) {
        return `This file is compressed with a method the browser cannot decompress (zip method ${zip.method}).`;
    }
    return undefined;
}

/** Where an entry's data starts, read off its local header. The local extra field can differ in
 *  length from the central one, which is why this needs the header itself. */
export function localDataOffset(entry: ArchiveEntry, header: Uint8Array): number {
    const data = view(header);
    if (header.length < LOCAL_HEADER_LENGTH || data.getUint32(0, true) !== LOCAL_SIGNATURE) {
        throw new ArchiveError(NOT_A_ZIP);
    }
    return entry.zip!.localHeaderOffset + LOCAL_HEADER_LENGTH
        + data.getUint16(26, true) + data.getUint16(28, true);
}
