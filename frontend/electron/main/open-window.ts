import { registerStorageHandlers } from './ipc/storage';
import { reconcilePostUpdate } from './post-update';
import type { SafeKv } from './storage/safe-kv';

interface Launch {
    kv: SafeKv;
    version: string;
    ipc: Parameters<typeof registerStorageHandlers>[1];
    BrowserWindow: Parameters<typeof registerStorageHandlers>[2];
    /** Registers the other handlers and creates the window. */
    openWindow: () => void;
}

/**
 * Opens the window without waiting for the store; settles once the store has been put right.
 *
 * The renderer's storage requests wait for `reconcilePostUpdate`, so its first read already sees
 * corrected flags: SafeKv survives quitAndInstall(), so an updated app would otherwise boot showing
 * the previous version's "update available" banner and never show the "updated to vX" toast. The
 * window does not wait: on a busy disk these few reads have taken half a minute, with nothing on
 * the screen.
 */
export function openWindowBeforeStore({ kv, version, ipc, BrowserWindow, openWindow }: Launch): Promise<void> {
    const reconciled = reconcilePostUpdate(kv, version);
    registerStorageHandlers(kv, ipc, BrowserWindow, reconciled);
    openWindow();
    return reconciled;
}
