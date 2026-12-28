import { Channels } from '../../shared/ipc-channels';
import { DISK_OPS, DiskOp, TokenLifetime } from '../../shared/disk';
import type { IpcRegistrar } from './caller';
import { DiskError, DiskHost } from '../disk/disk-host';
import { isCanonicalRelPath, Place, resolveIn, rootPath } from '../disk/disk-paths';
import { ReadTokens } from '../disk/read-tokens';

/** The part of a `WebContents` these handlers use: who asked, and when that page goes away. */
export interface DiskCaller {
    id: number;
    send(channel: string, ...args: unknown[]): void;
    isDestroyed(): boolean;
    on(event: 'did-navigate' | 'destroyed', listener: () => void): unknown;
}

export interface DiskDeps {
    host: DiskHost;
    tokens: ReadTokens;
    /** Home and the known folders, read on every call: a test moves Home with `app.setPath`. */
    places(): Place[];
    platform: string;
}

function refuse(message: string): never {
    throw new DiskError('EINVAL', message);
}

/**
 * This PC's channels (spec § 5), registered only while the main-process switch is on
 * (`disk-switch.ts`), and only through the guarded registrar, so the app's own window alone is
 * answered:
 *
 * - `disk:call(callId, op, args)`: one of `DISK_OPS`, checked here and forwarded to the disk
 *   process on absolute paths. The page names files by root and canonical id, never by path.
 * - `disk:cancel(callId)`: stops a call, which then rejects.
 * - `disk:token(rootId, relPath, lifetime)`: an `svfile:` URL for one file, after the disk process
 *   saw a file there. Tokens die with the page that minted them.
 */
export function registerDiskHandlers(ipc: IpcRegistrar, deps: DiskDeps): void {
    const calls = new Map<string, number>();
    const watched = new Set<number>();
    const callKey = (sender: DiskCaller, callId: unknown) => `${sender.id}:${String(callId)}`;

    const where = (rootId: unknown, relPath: unknown): string => {
        const base = typeof rootId === 'string' ? rootPath(rootId, deps.places(), deps.platform) : undefined;
        if (base === undefined) refuse('There is no such place on this computer.');
        if (!isCanonicalRelPath(relPath)) refuse('That is not a path on this computer.');
        return resolveIn(base, relPath, deps.platform);
    };

    ipc.on(Channels.DiskCancel, ({ sender }: { sender: DiskCaller }, callId: unknown) => {
        const id = calls.get(callKey(sender, callId));
        if (id !== undefined) deps.host.cancel(id);
    });

    ipc.handle(Channels.DiskCall, async ({ sender }: { sender: DiskCaller }, callId: unknown, op: unknown, args: unknown): Promise<unknown> => {
        if (!DISK_OPS.includes(op as DiskOp)) refuse('Unknown disk operation.');
        const a = (args ?? {}) as Record<string, unknown>;
        const key = callKey(sender, callId);
        let started: { id: number; result: Promise<unknown> };
        switch (op as DiskOp) {
            case 'roots':
                started = deps.host.start('roots', { places: deps.places() });
                break;
            case 'page.open':
                started = deps.host.start('page.open', { folder: where(a.rootId, a.path), foldersOnly: a.foldersOnly === true });
                break;
            case 'page.next':
            case 'page.close':
                if (typeof a.cursor !== 'string') refuse('That listing is not open.');
                started = deps.host.start(op as 'page.next' | 'page.close', { cursor: a.cursor });
                break;
            case 'stat':
                started = deps.host.start('stat', { path: where(a.rootId, a.path) });
                break;
        }
        calls.set(key, started.id);
        try {
            return await started.result;
        } finally {
            calls.delete(key);
        }
    });

    ipc.handle(Channels.DiskToken, async ({ sender }: { sender: DiskCaller }, rootId: unknown, relPath: unknown, lifetime: unknown): Promise<string> => {
        if (lifetime !== 'fetch' && lifetime !== 'viewer') refuse('Unknown token lifetime.');
        // A file has one id: `a.txt/` names a folder, so it is no file to read.
        if (typeof relPath === 'string' && (relPath === '' || relPath.endsWith('/'))) refuse('That is not a file on this computer.');
        const file = where(rootId, relPath);
        const found = await deps.host.call('stat', { path: file });
        if (found?.kind !== 'file') throw new DiskError('ENOENT', 'This file is no longer there.');
        if (!watched.has(sender.id)) {
            watched.add(sender.id);
            // A reload or a navigation is a new page, which holds none of the old one's tokens.
            sender.on('did-navigate', () => deps.tokens.pageGone(sender.id));
            sender.on('destroyed', () => {
                deps.tokens.pageGone(sender.id);
                watched.delete(sender.id);
            });
        }
        return deps.tokens.mint(sender.id, { rootId: rootId as string, relPath: relPath as string }, lifetime as TokenLifetime);
    });
}
