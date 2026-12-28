import { ByteSpan } from '../../../service/dto/byte-span';
import { concatBytes } from '../byte-reader';
import { asBlobPart } from '../../read-to-blob';

/** Test-only archive builders and an in-memory ranged reader. CRCs are left zero: the reader
 *  does not check them, and nothing here is meant to be opened by a real archiver. */

const encoder = new TextEncoder();

export interface ZipFixtureEntry {
    name: string;
    content?: string | Uint8Array;
    /** Deflate the data; stored otherwise. */
    deflate?: boolean;
    flags?: number;
    method?: number;
}

async function deflateRaw(bytes: Uint8Array): Promise<Uint8Array> {
    const stream = new Blob([asBlobPart(bytes)]).stream()
        .pipeThrough(new CompressionStream('deflate-raw') as unknown as TransformStream<Uint8Array, Uint8Array>);
    return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function gzip(bytes: Uint8Array): Promise<Uint8Array> {
    const stream = new Blob([asBlobPart(bytes)]).stream()
        .pipeThrough(new CompressionStream('gzip') as unknown as TransformStream<Uint8Array, Uint8Array>);
    return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** A gzip whose header stores `name`, as gzip(1) does for a named input. */
export async function gzipNamed(bytes: Uint8Array, name: string): Promise<Uint8Array> {
    const plain = await gzip(bytes);
    const named = concatBytes([plain.subarray(0, 10), encoder.encode(name + '\0'), plain.subarray(10)]);
    named[3] |= 0x08;
    return named;
}

/** The most a zstd block holds (RFC 8878 § 3.1.1.2.3), and the window these frames declare. */
const ZSTD_BLOCK = 128 * 1024;

/**
 * A zstd frame of stored (Raw) blocks, as a real encoder writes for data that will not compress:
 * the browser has no zstd encoder, and these exercise frames and block boundaries. Compressed
 * blocks are covered by a fixture Node made (`log-source.service.spec.ts`).
 */
export function zstdStored(bytes: Uint8Array): Uint8Array {
    // Magic, a descriptor with no content size, checksum or dictionary, and a 128 KiB window.
    const parts: Uint8Array[] = [new Uint8Array([0x28, 0xb5, 0x2f, 0xfd, 0x00, 0x38])];
    for (let at = 0; at === 0 || at < bytes.length; at += ZSTD_BLOCK) {
        const block = bytes.subarray(at, at + ZSTD_BLOCK);
        const last = at + ZSTD_BLOCK >= bytes.length ? 1 : 0;
        // Last_Block, Block_Type 0 (Raw) and Block_Size, little-endian in three bytes.
        const head = block.length << 3 | last;
        parts.push(new Uint8Array([head & 0xff, head >> 8 & 0xff, head >> 16 & 0xff]), block);
    }
    return concatBytes(parts);
}

function header(length: number, fill: (data: DataView) => void): Uint8Array {
    const bytes = new Uint8Array(length);
    fill(new DataView(bytes.buffer));
    return bytes;
}

/** A zip with the given entries; `comment` pads the end record. */
export async function makeZip(entries: ZipFixtureEntry[], opts: { comment?: string } = {}): Promise<Uint8Array> {
    const locals: Uint8Array[] = [];
    const centrals: Uint8Array[] = [];
    let offset = 0;
    for (const entry of entries) {
        const name = encoder.encode(entry.name);
        const raw = typeof entry.content === 'string' ? encoder.encode(entry.content) : entry.content ?? new Uint8Array(0);
        const data = entry.deflate ? await deflateRaw(raw) : raw;
        const method = entry.method ?? (entry.deflate ? 8 : 0);
        const flags = (entry.flags ?? 0) | 0x800;
        // A local extra field the central record does not carry, so the reader must use the local one.
        const localExtra = new Uint8Array([0xfe, 0xca, 3, 0, 1, 2, 3]);
        locals.push(header(30, d => {
            d.setUint32(0, 0x04034b50, true);
            d.setUint16(6, flags, true);
            d.setUint16(8, method, true);
            d.setUint32(18, data.length, true);
            d.setUint32(22, raw.length, true);
            d.setUint16(26, name.length, true);
            d.setUint16(28, localExtra.length, true);
        }), name, localExtra, data);
        centrals.push(header(46, d => {
            d.setUint32(0, 0x02014b50, true);
            d.setUint16(8, flags, true);
            d.setUint16(10, method, true);
            d.setUint16(12, (13 << 11) | (30 << 5), true);
            d.setUint16(14, ((2024 - 1980) << 9) | (5 << 5) | 17, true);
            d.setUint32(20, data.length, true);
            d.setUint32(24, raw.length, true);
            d.setUint16(28, name.length, true);
            d.setUint32(42, offset, true);
        }), name);
        offset += 30 + name.length + localExtra.length + data.length;
    }
    const directory = concatBytes(centrals);
    const comment = encoder.encode(opts.comment ?? '');
    const end = header(22, d => {
        d.setUint32(0, 0x06054b50, true);
        d.setUint16(8, entries.length, true);
        d.setUint16(10, entries.length, true);
        d.setUint32(12, directory.length, true);
        d.setUint32(16, offset, true);
        d.setUint16(20, comment.length, true);
    });
    return concatBytes([...locals, directory, end, comment]);
}

function tarHeader(name: string, size: number, type: string): Uint8Array {
    const block = new Uint8Array(512);
    const put = (at: number, text: string) => block.set(encoder.encode(text), at);
    put(0, name.slice(0, 100));
    put(100, '0000644\0');
    put(124, size.toString(8).padStart(11, '0') + '\0');
    put(136, (1700000000).toString(8).padStart(11, '0') + '\0');
    put(148, '        ');
    put(156, type);
    put(257, 'ustar\0');
    put(263, '00');
    const sum = block.reduce((n, b) => n + b, 0);
    put(148, sum.toString(8).padStart(6, '0') + '\0 ');
    return block;
}

function padded(bytes: Uint8Array): Uint8Array {
    const out = new Uint8Array(Math.ceil(bytes.length / 512) * 512);
    out.set(bytes);
    return out;
}

/** A ustar archive. Names over 100 bytes get a GNU long-name record, as GNU tar writes them. */
export function makeTar(entries: { name: string; content?: string; folder?: boolean; pax?: boolean }[]): Uint8Array {
    const parts: Uint8Array[] = [];
    for (const entry of entries) {
        const data = encoder.encode(entry.content ?? '');
        if (entry.name.length > 100) {
            const longName = encoder.encode(entry.name + '\0');
            parts.push(tarHeader('././@LongLink', longName.length, 'L'), padded(longName));
        }
        parts.push(tarHeader(entry.name, entry.folder ? 0 : data.length, entry.pax ? 'x' : entry.folder ? '5' : '0'));
        if (!entry.folder) { parts.push(padded(data)); }
    }
    parts.push(new Uint8Array(1024));
    return concatBytes(parts);
}

/**
 * Serves spans of `bytes` the way S3 does, in small chunks so every exact-length read has to
 * stitch them, and records each span asked for.
 */
export function bytesOf(bytes: Uint8Array, reads: (ByteSpan | 'whole')[] = []) {
    return (span: ByteSpan | 'whole'): Promise<ReadableStream<Uint8Array>> => {
        reads.push(span);
        const slice = span === 'whole' ? bytes
            : 'suffix' in span ? bytes.subarray(Math.max(0, bytes.length - span.suffix))
            : bytes.subarray(span.start, span.end ?? bytes.length);
        let at = 0;
        return Promise.resolve(new ReadableStream<Uint8Array>({
            pull: controller => {
                if (at >= slice.length) {
                    controller.close();
                    return;
                }
                controller.enqueue(slice.slice(at, at + 7));
                at += 7;
            },
        }));
    };
}

/**
 * What the browser hands back for an object stored with `Content-Encoding: gzip`: a plain GET
 * yields the decoded body, and a ranged one fails the way fetch does
 * (e2e/specs/web/content-encoding.spec.ts).
 */
export function decodedBytesOf(decoded: Uint8Array, reads: (ByteSpan | 'whole')[] = []) {
    const whole = bytesOf(decoded, reads);
    return (span: ByteSpan | 'whole'): Promise<ReadableStream<Uint8Array>> => span === 'whole'
        ? whole(span)
        : (reads.push(span), Promise.reject(new TypeError('Failed to fetch')));
}
