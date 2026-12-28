import type { Decompress } from 'fzstd';
import { ArchiveError } from './archive-index';

/**
 * A zstd stream (RFC 8878): Datadog's log archives (`.json.zst`), a lone `.zst`, a `.tar.zst`. No
 * browser's `DecompressionStream` reads zstd (Chromium 158 refuses `'zstd'`), so it is decoded with
 * fzstd, imported on first use (a type-only import stays out of the bundle). Which bodies are decoded
 * is `decodeIfCompressed`'s rule (`compression.ts`).
 */

/** A zstd frame starts with this, little-endian 0xFD2FB528. */
const ZSTD_MAGIC = [0x28, 0xb5, 0x2f, 0xfd];

/**
 * How long the decoder works before the page gets a turn. Measured on 64 MiB of JSON log in
 * Chromium: no task over 47 ms, at 160-190 MiB/s once warm, where the browser gunzips 850 MiB/s off
 * the page.
 */
const TURN_MS = 10;

/**
 * How much input is pushed at once, about 0.8 MiB of log. A Blob's stream can hand over a whole
 * file in one chunk, which fzstd would decode in one go: that was a 200 ms stall for 64 MiB of log.
 */
const SLICE = 64 * 1024;

const NOT_ZSTD = 'This file is not zstd-compressed, or it is damaged.';

/**
 * A turn of the page, through a message rather than `setTimeout`, which Chromium holds to at least
 * 4 ms from the fifth nested timer: a third of the decoder's time once a large file was under way.
 */
function nextTask(): Promise<void> {
    return new Promise(resolve => {
        const { port1, port2 } = new MessageChannel();
        port1.onmessage = () => {
            port1.close();
            resolve();
        };
        port2.postMessage(null);
    });
}

/** Whether bytes start with the zstd magic. */
export function isZstd(head: Uint8Array): boolean {
    return head.length >= ZSTD_MAGIC.length && ZSTD_MAGIC.every((byte, i) => head[i] === byte);
}

/**
 * Decodes every frame of a zstd stream as it passes, like `DecompressionStream('gzip')`. fzstd
 * decodes in JavaScript on the calling thread, so the input is pushed in slices and the page gets a
 * turn every `TURN_MS`: a read of a Blob already in memory can resolve without one. Bytes that are
 * not zstd, or end mid-frame, error the stream with an ArchiveError; a frame's optional checksum is not
 * checked. A reader that stops early errors it with its own reason, never as a damaged file.
 */
export function unzstdStream(): TransformStream<Uint8Array, Uint8Array> {
    let decoder: Decompress;
    let yieldedAt = performance.now();
    // What `enqueue` threw, so a reader that went away is not reported as a damaged file.
    let notDelivered: unknown;
    const push = (chunk: Uint8Array, final?: boolean) => {
        try {
            decoder.push(chunk, final);
        } catch (cause) {
            throw cause === notDelivered ? cause : new ArchiveError(NOT_ZSTD, { cause });
        }
    };
    return new TransformStream<Uint8Array, Uint8Array>({
        start: async controller => {
            const { Decompress } = await import('fzstd');
            // Each block fzstd hands out is an array of its own: it copies the block into its window after.
            decoder = new Decompress(block => {
                try {
                    if (block.length) { controller.enqueue(block); }
                } catch (error) {
                    notDelivered = error;
                    throw error;
                }
            });
        },
        transform: async chunk => {
            for (let at = 0; at < chunk.length; at += SLICE) {
                push(chunk.subarray(at, at + SLICE));
                if (performance.now() - yieldedAt >= TURN_MS) {
                    await nextTask();
                    yieldedAt = performance.now();
                }
            }
        },
        flush: () => push(new Uint8Array(0), true),
    });
}
