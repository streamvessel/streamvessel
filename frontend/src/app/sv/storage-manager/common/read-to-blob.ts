import { map, Observable } from 'rxjs';

/**
 * Bytes as a Blob part. Since TypeScript 5.7 a plain Uint8Array may sit on a SharedArrayBuffer,
 * which a Blob refuses, so the type no longer fits BlobPart. The bytes this app wraps come from
 * fetch and compression streams, the SDK and its own encoders, none of which share a buffer.
 */
export function asBlobPart(bytes: Uint8Array): BlobPart {
    return bytes as Uint8Array<ArrayBuffer>;
}

/**
 * Collects a body stream into a Blob, chunk by chunk, with a teardown that releases it.
 *
 * Response(stream).blob() is a promise, and unsubscribing cannot stop one — a cancelled
 * transfer would go on draining the source to EOF. Reading by hand gives a teardown that
 * releases the body.
 *
 * A Blob, not bytes: fetch and XMLHttpRequest take a 16 MiB byte body in some 200 ms of
 * main-thread time, and the SDK's signer hashes one first; a Blob goes in under a millisecond
 * and unsigned, like the slice of a picked file, and the chunks are never concatenated into
 * one buffer.
 *
 * `onChunk` hears the running total, from wherever the read runs: outside the Angular zone,
 * when the caller subscribed there.
 */
export function readToBlob(stream: ReadableStream<Uint8Array>,
                           onChunk?: (read: number) => void): Observable<Blob> {
    return new Observable<Blob>(subscriber => {
        const reader = stream.getReader();
        const chunks: BlobPart[] = [];
        let read = 0;
        let stopped = false;
        let failed = false;
        void (async () => {
            try {
                for (; ;) {
                    const { done, value } = await reader.read();
                    if (stopped) { return; }
                    if (done) { break; }
                    chunks.push(asBlobPart(value));
                    read += value.byteLength;
                    onChunk?.(read);
                }
                subscriber.next(new Blob(chunks));
                subscriber.complete();
            } catch (error) {
                failed = true;
                subscriber.error(error);
            }
        })();
        return () => {
            stopped = true;
            // A stream still readable, or already closed, cancels cleanly; one that failed
            // would reject a second time with its error. No handler on the promise either
            // way: it would run inside the zone that tore this down, a change detection
            // pass per part.
            if (!failed) {
                void reader.cancel();
            }
        };
    });
}

/**
 * Reads a body chunk by chunk, up to `maxBytes`, and emits what it read. The reader is cancelled
 * as soon as the cap is reached, which stops the transfer instead of draining it to EOF, and on
 * teardown, which is how a closed viewer stops its read. `onChunk` hears the running total.
 */
export function collectChunks(stream: ReadableStream<Uint8Array>,
                              { maxBytes = Infinity, onChunk }: { maxBytes?: number; onChunk?: (read: number) => void } = {},
): Observable<BlobPart[]> {
    return new Observable<BlobPart[]>(subscriber => {
        const reader = stream.getReader();
        const chunks: BlobPart[] = [];
        let read = 0;
        let stopped = false;
        let settled = false;
        void (async () => {
            try {
                while (read < maxBytes) {
                    const { done, value } = await reader.read();
                    if (stopped) { return; }
                    if (done) { break; }
                    chunks.push(asBlobPart(value));
                    read += value.byteLength;
                    onChunk?.(read);
                }
                settled = true;
                if (read >= maxBytes) {
                    void reader.cancel();
                }
                subscriber.next(chunks);
                subscriber.complete();
            } catch (error) {
                settled = true;
                subscriber.error(error);
            }
        })();
        return () => {
            stopped = true;
            if (!settled) {
                void reader.cancel();
            }
        };
    });
}

/** The first `maxBytes` of a body, as a Blob, with the rest left unread. A body shorter than
 *  `maxBytes` comes back whole. */
export function readHeadToBlob(stream: ReadableStream<Uint8Array>, maxBytes: number,
                               onChunk?: (read: number) => void): Observable<Blob> {
    return collectChunks(stream, { maxBytes, onChunk }).pipe(map(chunks => new Blob(chunks).slice(0, maxBytes)));
}
