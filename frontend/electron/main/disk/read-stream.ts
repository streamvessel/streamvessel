import type { DiskFailure } from './disk-ops';

/**
 * One `svfile:` response's body, carried from the disk process to main over a `MessagePort` of
 * its own (spec § 12.1: the file is opened and read in the disk process, never in main). Main
 * asks for chunks with credit, so the disk process reads no further ahead than main has room for;
 * main cancels when the page stops reading (a `<video>` seeks, a fetch is aborted).
 */
export type StreamMessage =
    | { credit: number }
    | { cancel: true }
    | { chunk: Uint8Array }
    | { end: true }
    | { error: DiskFailure };

/** The part of a port either end uses: Electron's `MessagePortMain`, or Node's in the tests. */
export interface ChunkPort {
    post(message: StreamMessage): void;
    onMessage(listener: (message: StreamMessage) => void): void;
    onClose(listener: () => void): void;
    close(): void;
}

/** Electron's `MessagePortMain`, as far as `chunkPortOf` reads it. */
export interface MainPortLike {
    postMessage(message: unknown): void;
    on(event: 'message', listener: (event: { data: unknown }) => void): unknown;
    on(event: 'close', listener: () => void): unknown;
    start(): void;
    close(): void;
}

export function chunkPortOf(port: MainPortLike): ChunkPort {
    return {
        post: message => port.postMessage(message),
        onMessage: listener => {
            port.on('message', event => listener(event.data as StreamMessage));
            port.start();
        },
        onClose: listener => port.on('close', listener),
        close: () => port.close(),
    };
}

/**
 * How long the disk process holds a file open for a body nobody reads or cancels. A response
 * the page let go of without cancelling would otherwise keep its handle until the app quits.
 */
export const STALLED_BODY_MS = 30_000;

/** What the disk process reads a body from: a Node stream over the open file. */
export interface ChunkSource extends AsyncIterable<Uint8Array> {
    destroy(): void;
}

/**
 * The disk process's end: sends `source` chunk by chunk as main grants credit, then `end`. A
 * cancel, a closed port or `stalledMs` without credit destroys the source, which closes the file.
 * Resolves once the source is let go of, whichever way.
 */
export function pumpTo(port: ChunkPort, source: ChunkSource, stalledMs = STALLED_BODY_MS): Promise<void> {
    let credit = 0;
    let stopped = false;
    let wake: (() => void) | undefined;
    let stall: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
        if (stopped) return;
        stopped = true;
        clearTimeout(stall);
        source.destroy();
        wake?.();
    };
    const waitForCredit = () => {
        stall = setTimeout(() => {
            stop();
            port.close();
        }, stalledMs);
        stall.unref?.();
        return new Promise<void>(resolve => {
            wake = resolve;
        }).finally(() => clearTimeout(stall));
    };
    port.onMessage(message => {
        if ('credit' in message) {
            credit += message.credit;
            wake?.();
        } else if ('cancel' in message) {
            stop();
            port.close();
        }
    });
    port.onClose(stop);
    return (async () => {
        try {
            for await (const chunk of source) {
                while (credit === 0 && !stopped) await waitForCredit();
                if (stopped) return;
                credit--;
                port.post({ chunk: new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength) });
            }
            if (!stopped) port.post({ end: true });
        } catch (error) {
            const err = error as NodeJS.ErrnoException;
            if (!stopped) port.post({ error: { code: typeof err?.code === 'string' ? err.code : 'EIO', message: 'This file could not be read.' } });
        } finally {
            stop();
            port.close();
        }
    })();
}

/** Chunks main lets the disk process read ahead of the page. */
const READ_AHEAD = 4;

/**
 * Main's end: the body as a web stream, which the protocol handler answers with. `ended` is
 * called once, when the body was read to its end, failed, or was cancelled.
 */
export function streamFromPort(port: ChunkPort, ended: () => void = () => undefined): ReadableStream<Uint8Array> {
    let finished = false;
    let arrived: (() => void) | undefined;
    const finish = () => {
        if (finished) return false;
        finished = true;
        ended();
        return true;
    };
    return new ReadableStream<Uint8Array>({
        start(controller) {
            port.onMessage(message => {
                if (finished) return;
                if ('chunk' in message) {
                    controller.enqueue(message.chunk);
                } else if ('end' in message) {
                    finish();
                    controller.close();
                    port.close();
                } else if ('error' in message) {
                    finish();
                    controller.error(new Error(`[${message.error.code}] ${message.error.message}`));
                    port.close();
                }
                arrived?.();
            });
            port.onClose(() => {
                // Closed before the end: the disk process went away, or let go of a stalled body.
                if (finish()) controller.error(new Error('[EIO] The disk service stopped reading this file.'));
                arrived?.();
            });
        },
        pull() {
            if (finished) return undefined;
            port.post({ credit: 1 });
            return new Promise<void>(resolve => {
                arrived = resolve;
            });
        },
        cancel() {
            if (!finish()) return;
            port.post({ cancel: true });
            port.close();
        },
    }, { highWaterMark: READ_AHEAD });
}
