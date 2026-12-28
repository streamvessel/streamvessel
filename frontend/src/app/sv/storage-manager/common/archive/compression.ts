import { peek } from './byte-reader';
import { isGzip } from './gzip-format';
import { isZstd, unzstdStream } from './zstd-format';

/**
 * The one rule for a gzip- or zstd-wrapped body (`.gz`, `.tar.gz`, `.zst`, `.tar.zst`, a log
 * archive): decoded only while its bytes still start with the format's magic, so an object stored
 * with `Content-Encoding: gzip` (or `zstd`), which the browser has already decoded, passes as it is.
 * The magic decides, not the name: what a decoded body starts with is its own content, and neither
 * magic is the start of a tar or a log. One layer only: a lone file compressed twice and served
 * with one layer already taken off (`a.zst.gz` stored with `Content-Encoding: gzip`) shows what the
 * inner layer holds, not the `.zst`.
 */
export async function decodeIfCompressed(body: ReadableStream<Uint8Array>): Promise<ReadableStream<Uint8Array>> {
    const { head, stream } = await peek(body, 4);
    if (isZstd(head)) { return stream.pipeThrough(unzstdStream()); }
    if (isGzip(head)) {
        return stream.pipeThrough(new DecompressionStream('gzip') as unknown as TransformStream<Uint8Array, Uint8Array>);
    }
    return stream;
}
