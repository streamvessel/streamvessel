import { execFile } from 'child_process';
import { DiskOps, failureOf } from './disk-ops';
import { runBytes, windowsHiddenNames } from './disk-hidden';
import type { DiskRequest, DiskReply } from './disk-host';
import { openRead } from './disk-reads';
import { chunkPortOf, MainPortLike } from './read-stream';
import { DiskWrites, SaveFetch } from './disk-writes';
import { DriveSpace } from './disk-space';
import { DISK_JOURNAL_ARG } from '../../shared/disk';

/**
 * The disk process's entry (`utilityProcess.fork`, spec § 12.1). It takes commands from main
 * alone, through `process.parentPort`, and opens no socket or pipe. File work runs here rather
 * than in main because a dead network drive can hold libuv's threads, and in main that would
 * freeze the settings store with them.
 */
const run = (file: string, args: string[]) => new Promise<string>((resolve, reject) => {
    execFile(file, args, { windowsHide: true, timeout: 10_000 }, (error, stdout) => error ? reject(error) : resolve(String(stdout)));
});
// Windows alone keeps a hidden attribute that a listing cannot see; elsewhere a dot-name says it.
const ops = new DiskOps(process.platform, run, undefined,
    process.platform === 'win32' ? windowsHiddenNames(runBytes) : undefined);

/**
 * Electron's `net.fetch` where this process has it (Chromium's network stack: the system's proxy
 * and certificates, as main's Download uses), else Node's.
 */
function fetcher(): SaveFetch {
    try {
        const { net } = require('electron') as { net?: { fetch: SaveFetch } };
        if (net?.fetch) return (url, init) => net.fetch(url, init);
    } catch {
        // Not in Electron.
    }
    return (url, init) => fetch(url, init);
}
/** Where writes note their temporary files (`DiskWrites`): main names it, in the app's user data. */
const journal = process.argv.find(arg => arg.startsWith(DISK_JOURNAL_ARG))?.slice(DISK_JOURNAL_ARG.length) || undefined;
const writes = new DiskWrites(process.platform, run, fetcher(), journal);
const space = new DriveSpace();

/** Calls under way, and those of them main gave up on, whose answers are dropped. */
const running = new Set<number>();
const cancelled = new Set<number>();

/** Stops a call main cancelled, where it can be stopped: a transfer's stream. */
const aborts = new Map<number, AbortController>();

async function answer(request: Extract<DiskRequest, { op: string }>, ports: readonly MainPortLike[]): Promise<unknown> {
    const { id } = request;
    const signal = new AbortController();
    aborts.set(id, signal);
    let last = 0;
    // A few readings a second at most: each is a message to main and on to the page.
    const onBytes = (bytes: number) => {
        const now = Date.now();
        if (now - last < 200) return;
        last = now;
        port.postMessage({ id, progress: bytes });
    };
    try {
        return await serve(request, ports, onBytes, signal.signal);
    } finally {
        aborts.delete(id);
    }
}

async function serve(request: Extract<DiskRequest, { op: string }>, ports: readonly MainPortLike[],
                     onBytes: (bytes: number) => void, signal: AbortSignal): Promise<unknown> {
    const { op, args } = request;
    switch (op) {
        case 'roots': return ops.roots(args.places);
        case 'page.open': return ops.open(args.folder, args.foldersOnly);
        case 'page.next': return ops.next(args.cursor);
        case 'page.close': return ops.close(args.cursor);
        case 'stat': return ops.stat(args.path);
        // The bytes of an `svfile:` response, read here rather than in main (spec § 12.1).
        case 'read.open': return openRead(args, ports[0] ? chunkPortOf(ports[0]) : undefined);
        case 'mkdir': return writes.mkdir(args.path);
        case 'rename': return writes.rename(args.from, args.to);
        case 'copy': return writes.copy(args.from, args.to, args.move, signal);
        case 'moveFolder': return writes.moveFolder(args.from, args.to);
        case 'saveUrl': return writes.saveUrl(args.url, args.to, onBytes, signal);
        case 'copyFromPath': return writes.copyFromPath(args.from, args.to, onBytes, signal);
        case 'writeBytes': return writes.writeBytes(args.to, args.bytes, args.mark, signal);
        case 'writeStream': return writes.writeStream(request.id, args.to, args.mark, onBytes, signal);
        case 'writeChunk': return writes.writeChunk(args.stream, args.bytes, args.end);
        case 'remove': return writes.remove(args.paths);
        case 'removeEmptied': return writes.removeEmptied(args.paths);
        case 'binCheck': return writes.binCheck(args.paths);
        case 'space': return space.of(args.paths);
        default: throw Object.assign(new Error(`Unknown operation ${String(op)}`), { code: 'EOP' });
    }
}

interface ParentPort {
    on(event: 'message', fn: (e: { data: DiskRequest; ports?: MainPortLike[] }) => void): void;
    postMessage(m: DiskReply): void;
}

const port = (process as unknown as { parentPort: ParentPort }).parentPort;

port.on('message', ({ data, ports }) => {
    if ('cancel' in data) {
        ports?.forEach(p => p.close());
        if (running.has(data.cancel)) cancelled.add(data.cancel);
        aborts.get(data.cancel)?.abort();
        return;
    }
    const { id } = data;
    running.add(id);
    const settle = (reply: DiskReply) => {
        running.delete(id);
        if (!cancelled.delete(id)) port.postMessage(reply);
    };
    answer(data, ports ?? []).then(value => settle({ id, value }), error => settle({ id, error: failureOf(error) }));
});
