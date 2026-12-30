import type { DiskEntry, DiskPage, DiskSpace } from '../../shared/disk';
import type { DiskFailure } from './disk-ops';
import type { Place } from './disk-paths';
import type { ReadHead, ReadRequest } from './disk-reads';
import type { TrashVerdict } from './recycle-bin';

/** What main sends the disk process: an operation on absolute paths, or a cancel. */
export type DiskRequest =
    | { id: number; op: 'roots'; args: { places: Place[] } }
    | { id: number; op: 'page.open'; args: { folder: string; foldersOnly?: boolean } }
    | { id: number; op: 'page.next'; args: { cursor: string } }
    | { id: number; op: 'page.close'; args: { cursor: string } }
    | { id: number; op: 'stat'; args: { path: string } }
    /** An `svfile:` response: the head comes back as the answer, the body on the port sent with it. */
    | { id: number; op: 'read.open'; args: ReadRequest }
    | { id: number; op: 'mkdir'; args: { path: string } }
    | { id: number; op: 'rename'; args: { from: string; to: string } }
    | { id: number; op: 'copy'; args: { from: string; to: string; move: boolean } }
    | { id: number; op: 'moveFolder'; args: { from: string; to: string } }
    | { id: number; op: 'saveUrl'; args: { url: string; to: string } }
    | { id: number; op: 'copyFromPath'; args: { from: string; to: string } }
    | { id: number; op: 'writeBytes'; args: { to: string; bytes: Uint8Array; mark: boolean } }
    | { id: number; op: 'writeStream'; args: { to: string; mark: boolean } }
    | { id: number; op: 'writeChunk'; args: { stream: number; bytes: Uint8Array; end: boolean } }
    | { id: number; op: 'remove'; args: { paths: string[] } }
    | { id: number; op: 'removeEmptied'; args: { paths: string[] } }
    | { id: number; op: 'binCheck'; args: { paths: string[] } }
    | { id: number; op: 'space'; args: { paths: string[] } }
    | { cancel: number };

/** What the disk process answers: a result or a failure, and on the way, bytes written. */
export type DiskReply =
    | { id: number; value: unknown }
    | { id: number; error: DiskFailure }
    | { id: number; progress: number };

export type HostedOp = Exclude<DiskRequest, { cancel: number }>;

/** Each operation's arguments, by name. */
export type DiskArgs = { [K in HostedOp['op']]: Extract<HostedOp, { op: K }>['args'] };

export interface DiskResults {
    roots: string[];
    'page.open': DiskPage;
    'page.next': DiskPage;
    'page.close': void;
    stat: DiskEntry | null;
    'read.open': ReadHead;
    mkdir: void;
    rename: void;
    copy: { size: number };
    moveFolder: { moved: boolean };
    saveUrl: { size: number };
    copyFromPath: { size: number };
    writeBytes: { size: number };
    writeStream: { size: number };
    writeChunk: void;
    remove: (string | undefined)[];
    removeEmptied: number;
    binCheck: TrashVerdict[];
    space: (DiskSpace | null)[];
}

/** The part of Electron's `UtilityProcess` the host uses. */
export interface DiskChild {
    /** `transfer` hands the child a port: Electron's `MessagePortMain`. */
    postMessage(message: DiskRequest, transfer?: unknown[]): void;
    on(event: 'message', listener: (message: DiskReply) => void): unknown;
    on(event: 'exit', listener: (code: number) => void): unknown;
}

/** A failed disk operation, carrying Node's code so the page can say what went wrong. */
export class DiskError extends Error {
    constructor(readonly code: string, message: string) {
        // The code goes in the message too: an `invoke` rejection reaches the page as its message alone.
        super(`[${code}] ${message}`);
        this.name = 'DiskError';
    }
}

export const RESTARTED = 'The disk service restarted. Try again.';

interface Pending {
    resolve(value: unknown): void;
    reject(error: Error): void;
    onProgress?(bytes: number): void;
}

/**
 * Main's end of the disk process (spec § 12.1): forked on the first call and again after it exits,
 * with no backoff. A call in flight when it exits fails with `RESTARTED`, and a cancelled call
 * fails at once, its late answer dropped on both sides.
 */
export class DiskHost {

    private child: DiskChild | undefined;
    private readonly pending = new Map<number, Pending>();
    private serial = 0;

    constructor(private readonly fork: () => DiskChild) {
    }

    /** Starts `request` and names it, so `cancel` can stop it. `transfer` goes with it to the child. */
    start<K extends keyof DiskArgs>(op: K, args: DiskArgs[K], transfer?: unknown[],
                                    onProgress?: (bytes: number) => void): { id: number; result: Promise<DiskResults[K]> } {
        const id = ++this.serial;
        const result = new Promise<DiskResults[K]>((resolve, reject) => {
            this.pending.set(id, { resolve, reject, onProgress });
        });
        const message = { id, op, args } as unknown as DiskRequest;
        if (transfer?.length) this.process().postMessage(message, transfer);
        else this.process().postMessage(message);
        return { id, result };
    }

    call<K extends keyof DiskArgs>(op: K, args: DiskArgs[K]): Promise<DiskResults[K]> {
        return this.start(op, args).result;
    }

    cancel(id: number): void {
        const held = this.pending.get(id);
        if (!held) return;
        this.pending.delete(id);
        this.child?.postMessage({ cancel: id });
        held.reject(new DiskError('ECANCELED', 'Cancelled.'));
    }

    /** How many calls wait on an answer, for the tests. */
    get inFlight(): number {
        return this.pending.size;
    }

    private process(): DiskChild {
        if (this.child) return this.child;
        const child = this.fork();
        child.on('message', reply => this.settle(reply));
        child.on('exit', () => {
            if (this.child !== child) return;
            this.child = undefined;
            const failed = [...this.pending.values()];
            this.pending.clear();
            for (const held of failed) held.reject(new DiskError('ERESTARTED', RESTARTED));
        });
        this.child = child;
        return child;
    }

    private settle(reply: DiskReply): void {
        const held = this.pending.get(reply.id);
        if (!held) return;
        if ('progress' in reply) {
            held.onProgress?.(reply.progress);
            return;
        }
        this.pending.delete(reply.id);
        if ('error' in reply) held.reject(new DiskError(reply.error.code, reply.error.message));
        else held.resolve(reply.value);
    }
}
