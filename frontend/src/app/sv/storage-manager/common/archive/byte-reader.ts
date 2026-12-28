/**
 * Exact-length reads over a stream, which arrives in chunks of whatever size the network chose.
 * Deliberately a class over a plain reader rather than an async generator: see
 * `docs/design-notes/build-and-environments.md` for what esbuild's lowering does to those.
 */
export class ByteReader {
    private chunk: Uint8Array = new Uint8Array(0);
    private at = 0;
    private consumed = 0;

    constructor(private readonly reader: ReadableStreamDefaultReader<Uint8Array>) {
    }

    /** Bytes handed out or skipped so far. */
    get offset(): number {
        return this.consumed;
    }

    private async fill(): Promise<boolean> {
        while (this.at >= this.chunk.length) {
            const { done, value } = await this.reader.read();
            if (done) { return false; }
            this.chunk = value;
            this.at = 0;
        }
        return true;
    }

    /** Up to `length` bytes of the current chunk, which must not be empty. A view, not a copy:
     *  the reader replaces its chunk rather than writing into it. */
    private advance(length: number): Uint8Array {
        const take = Math.min(length, this.chunk.length - this.at);
        const bytes = this.chunk.subarray(this.at, this.at + take);
        this.at += take;
        this.consumed += take;
        return bytes;
    }

    /** Exactly `length` bytes, or null if the stream ended first. */
    async read(length: number): Promise<Uint8Array | null> {
        const out = new Uint8Array(length);
        let filled = 0;
        while (filled < length) {
            if (!await this.fill()) { return null; }
            const bytes = this.advance(length - filled);
            out.set(bytes, filled);
            filled += bytes.length;
        }
        return out;
    }

    /** False if the stream ended first. */
    async skip(length: number): Promise<boolean> {
        let left = length;
        while (left > 0) {
            if (!await this.fill()) { return false; }
            left -= this.advance(left).length;
        }
        return true;
    }

    /** The next `length` bytes as a stream of their own; the reader is spent afterwards. */
    take(length: number): ReadableStream<Uint8Array> {
        let left = length;
        return new ReadableStream<Uint8Array>({
            pull: async controller => {
                if (left === 0) {
                    controller.close();
                    void this.cancel();
                    return;
                }
                if (!await this.fill()) {
                    controller.error(new Error('The archive ended before this file did.'));
                    return;
                }
                const bytes = this.advance(left);
                left -= bytes.length;
                controller.enqueue(bytes);
            },
            cancel: () => this.cancel(),
        });
    }

    cancel(): Promise<void> {
        return this.reader.cancel().catch(() => undefined);
    }
}

/** The parts, end to end, in one buffer. */
export function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
    if (parts.length === 1) { return parts[0]; }
    const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
    let at = 0;
    for (const part of parts) {
        out.set(part, at);
        at += part.length;
    }
    return out;
}

/**
 * A stream's bytes in one buffer. Read by hand rather than through `new Response(stream)`, which
 * reports any error the stream raises as a bare "Failed to fetch" and so would swallow every
 * explanation an ArchiveError carries.
 */
export async function readAll(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
    const reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    for (;;) {
        const { done, value } = await reader.read();
        if (done) { return concatBytes(chunks); }
        chunks.push(value);
    }
}

/** At least the first `length` bytes (fewer only if the stream is shorter), and the stream as it
 *  was, those bytes included. */
export async function peek(stream: ReadableStream<Uint8Array>, length: number):
        Promise<{ head: Uint8Array; stream: ReadableStream<Uint8Array> }> {
    const reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    let held = 0;
    while (held < length) {
        const { done, value } = await reader.read();
        if (done) { break; }
        chunks.push(value);
        held += value.length;
    }
    const head = concatBytes(chunks);
    return {
        head,
        stream: new ReadableStream<Uint8Array>({
            start: controller => { if (head.length) { controller.enqueue(head); } },
            pull: async controller => {
                const { done, value } = await reader.read();
                if (done) { controller.close(); } else { controller.enqueue(value); }
            },
            cancel: reason => reader.cancel(reason),
        }),
    };
}
