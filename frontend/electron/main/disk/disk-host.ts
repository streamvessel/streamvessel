import type { DiskEntry, DiskPage } from '../../shared/disk';
import type { DiskFailure } from './disk-ops';
import type { Place } from './disk-paths';

/** What main sends the disk process: an operation on absolute paths, or a cancel. */
export type DiskRequest =
    | { id: number; op: 'roots'; args: { places: Place[] } }
    | { id: number; op: 'page.open'; args: { folder: string; foldersOnly?: boolean } }
    | { id: number; op: 'page.next'; args: { cursor: string } }
    | { id: number; op: 'page.close'; args: { cursor: string } }
    | { id: number; op: 'stat'; args: { path: string } }
    | { cancel: number };

/** What the disk process answers: a result or a failure. */
export type DiskReply =
    | { id: number; value: unknown }
    | { id: number; error: DiskFailure };

export type HostedOp = Exclude<DiskRequest, { cancel: number }>;

/** Each operation's arguments, by name. */
export type DiskArgs = { [K in HostedOp['op']]: Extract<HostedOp, { op: K }>['args'] };

export interface DiskResults {
    roots: string[];
    'page.open': DiskPage;
    'page.next': DiskPage;
    'page.close': void;
    stat: DiskEntry | null;
}

/** The part of Electron's `UtilityProcess` the host uses. */
export interface DiskChild {
    postMessage(message: DiskRequest): void;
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

    /** Starts `request` and names it, so `cancel` can stop it. */
    start<K extends keyof DiskArgs>(op: K, args: DiskArgs[K]): { id: number; result: Promise<DiskResults[K]> } {
        const id = ++this.serial;
        const result = new Promise<DiskResults[K]>((resolve, reject) => {
            this.pending.set(id, { resolve, reject });
        });
        this.process().postMessage({ id, op, args } as unknown as DiskRequest);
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
        this.pending.delete(reply.id);
        if ('error' in reply) held.reject(new DiskError(reply.error.code, reply.error.message));
        else held.resolve(reply.value);
    }
}
