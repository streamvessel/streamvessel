import { execFile } from 'child_process';
import { DiskOps, failureOf } from './disk-ops';
import type { DiskRequest, DiskReply } from './disk-host';

/**
 * The disk process's entry (`utilityProcess.fork`, spec § 12.1). It takes commands from main
 * alone, through `process.parentPort`, and opens no socket or pipe. File work runs here rather
 * than in main because a dead network drive can hold libuv's threads, and in main that would
 * freeze the settings store with them.
 */
const ops = new DiskOps(process.platform, (file, args) => new Promise((resolve, reject) => {
    execFile(file, args, { windowsHide: true, timeout: 10_000 }, (error, stdout) => error ? reject(error) : resolve(String(stdout)));
}));

/** Calls under way, and those of them main gave up on, whose answers are dropped. */
const running = new Set<number>();
const cancelled = new Set<number>();

async function answer(request: Extract<DiskRequest, { op: string }>): Promise<unknown> {
    const { op, args } = request;
    switch (op) {
        case 'roots': return ops.roots(args.places);
        case 'page.open': return ops.open(args.folder, args.foldersOnly);
        case 'page.next': return ops.next(args.cursor);
        case 'page.close': return ops.close(args.cursor);
        case 'stat': return ops.stat(args.path);
        default: throw Object.assign(new Error(`Unknown operation ${String(op)}`), { code: 'EOP' });
    }
}

const port = (process as unknown as { parentPort: { on(event: 'message', fn: (e: { data: DiskRequest }) => void): void; postMessage(m: DiskReply): void } }).parentPort;

port.on('message', ({ data }) => {
    if ('cancel' in data) {
        if (running.has(data.cancel)) cancelled.add(data.cancel);
        return;
    }
    const { id } = data;
    running.add(id);
    const settle = (reply: DiskReply) => {
        running.delete(id);
        if (!cancelled.delete(id)) port.postMessage(reply);
    };
    answer(data).then(value => settle({ id, value }), error => settle({ id, error: failureOf(error) }));
});
