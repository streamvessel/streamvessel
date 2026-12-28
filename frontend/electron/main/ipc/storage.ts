import type { SafeKv, StorageChange } from '../storage/safe-kv';
import { Channels } from '../../shared/ipc-channels';
import type { IpcRegistrar } from './caller';

interface BrowserWindowLike {
    webContents: { send(channel: string, payload: unknown): void };
}

interface BrowserWindowClassLike {
    getAllWindows(): BrowserWindowLike[];
}

/**
 * `ready` settles once the store may be read: until then a request waits, and a change is not
 * announced, so the window can open before the store has been put right (post-update.ts).
 */
export function registerStorageHandlers(
    kv: SafeKv,
    ipc: IpcRegistrar,
    BrowserWindow: BrowserWindowClassLike,
    ready?: Promise<void>,
): void {
    ipc.handle(Channels.StorageGet, async (_e, key: string) => { await ready; return kv.get(key); });
    ipc.handle(Channels.StorageSet, async (_e, key: string, value: unknown) => { await ready; return kv.set(key, value); });
    ipc.handle(Channels.StorageRemove, async (_e, key: string) => { await ready; return kv.remove(key); });
    ipc.handle(Channels.StorageGetAll, async (_e, prefix: string) => { await ready; return kv.getAllWithPrefix(prefix); });

    let announcing = ready === undefined;
    void ready?.then(() => { announcing = true; });
    kv.on('changed', (change: StorageChange) => {
        if (!announcing) return;
        for (const win of BrowserWindow.getAllWindows()) {
            win.webContents.send(Channels.StorageChanged, change);
        }
    });
}
