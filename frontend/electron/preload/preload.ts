import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { AppMenuEntry, AppMenuState, NativeEditRole, StorageChangedEvent, UpdateCheckOutcome, UpdaterStatusEvent } from '../shared/ipc-channels';

// Channel strings are inlined here because sandboxed preloads can only
// `require()` Electron built-ins — a runtime `require('../shared/ipc-channels')`
// fails to resolve and the entire contextBridge wiring never runs. Type-only
// imports above compile away and are safe. Keep these values in lock-step with
// `electron/shared/ipc-channels.ts` (the main process consumes them from there).
const STORAGE_GET = 'storage:get';
const STORAGE_SET = 'storage:set';
const STORAGE_REMOVE = 'storage:remove';
const STORAGE_GET_ALL = 'storage:getAll';
const STORAGE_CHANGED = 'storage:changed';
const UPDATER_STATUS = 'updater:status';
const UPDATER_APPLY = 'updater:apply';
const UPDATER_GET_STATUS = 'updater:getStatus';
const UPDATER_CHECK = 'updater:check';
const PROBE_GET = 'probe:get';
const PROBE_CANCEL = 'probe:cancel';
const MENU_SET = 'menu:set';
const MENU_COMMAND = 'menu:command';
const MENU_NATIVE = 'menu:native';
const MENU_STATE = 'menu:state';
const DOWNLOADS_SAVE = 'downloads:save';
const DEFAULT_APP_OPEN = 'default-app:open';
const DEFAULT_APP_CANCEL = 'default-app:cancel';
const DEFAULT_APP_PROGRESS = 'default-app:progress';
const SIGN_IN_LISTEN = 'sign-in:listen';
const SIGN_IN_OPEN = 'sign-in:open';
const SIGN_IN_CANCEL = 'sign-in:cancel';
const DISK_CALL = 'disk:call';
const DISK_CANCEL = 'disk:cancel';
const DISK_TOKEN = 'disk:token';
const DISK_PROGRESS = 'disk:progress';
const DISK_TRASH = 'disk:trash';
const DISK_SHOW_IN_FOLDER = 'disk:showInFolder';
const DISK_OPEN_WITH_DEFAULT = 'disk:openWithDefault';
const DISK_PINS = 'disk:pins';
const DISK_PIN = 'disk:pin';
const DISK_UNPIN = 'disk:unpin';
const DISK_WATCH = 'disk:watch';
const DISK_UNWATCH = 'disk:unwatch';
const DISK_CHANGED = 'disk:changed';
const DISK_DRAG_OUT = 'disk:dragOut';

/** Duplicated from `electron/main/ipc/probe.ts` — a sandboxed preload can only `require()`
 *  Electron's own built-ins, so an import reaching into `electron/main/` would fail to resolve
 *  and silently drop the entire contextBridge wiring, not just this channel. Keep this in
 *  lock-step with the main-process copy by hand, as `UpdaterStatusEvent` already is. */
interface ProbeAnswer {
    status: number;
    etag?: string;
    contentRange?: string;
    contentType?: string;
    failure?: 'blocked' | 'timeout' | 'network';
}

/** A value main put on this renderer's command line (`RUNTIME_ARGS` in `electron/shared/ipc-channels.ts`). */
function runtimeArg(name: string): string | undefined {
    return process.argv.find(arg => arg.startsWith(name))?.slice(name.length);
}

const version = runtimeArg('--sv-version=');
// Only an explicit "false" warns: an argument that is missing says nothing either way.
const storageEncrypted = runtimeArg('--sv-storage-encrypted=') !== 'false';
/** Where a picked or dropped `File` is on this computer, or '' for one that is not a file here. */
function pathOf(file: File): string {
    try {
        return webUtils.getPathForFile(file);
    } catch {
        return '';
    }
}

/** A drive's own absolute path, with no `..`: on Windows no share (`\\host\…`) or device path. */
function plainPath(from: string): boolean {
    if (!from) return false;
    const win = process.platform === 'win32';
    if (win ? !/^[A-Za-z]:[\\/]/.test(from) : !from.startsWith('/')) return false;
    return !from.split(win ? /[\\/]/ : /\//).includes('..');
}

// Only where main serves the disk: elsewhere (macOS, Linux) the page lists no This PC.
const diskServed = runtimeArg('--sv-disk-served=') === 'true';
const trashName = runtimeArg('--sv-trash-name=') || 'the Recycle Bin';

contextBridge.exposeInMainWorld('electronAPI', {
    storage: {
        get: <T>(key: string): Promise<T | undefined> =>
            ipcRenderer.invoke(STORAGE_GET, key),
        set: (key: string, value: unknown): Promise<void> =>
            ipcRenderer.invoke(STORAGE_SET, key, value),
        remove: (key: string): Promise<void> =>
            ipcRenderer.invoke(STORAGE_REMOVE, key),
        getAllWithPrefix: (prefix: string): Promise<Record<string, unknown>> =>
            ipcRenderer.invoke(STORAGE_GET_ALL, prefix),
        onChanged: (callback: (event: StorageChangedEvent) => void): (() => void) => {
            const handler = (_e: unknown, change: StorageChangedEvent) => callback(change);
            ipcRenderer.on(STORAGE_CHANGED, handler);
            return () => ipcRenderer.off(STORAGE_CHANGED, handler);
        },
    },
    runtime: {
        version,
        storageEncrypted,
    },
    updater: {
        onStatus: (callback: (event: UpdaterStatusEvent) => void): (() => void) => {
            const handler = (_e: unknown, status: UpdaterStatusEvent) => callback(status);
            ipcRenderer.on(UPDATER_STATUS, handler);
            return () => ipcRenderer.off(UPDATER_STATUS, handler);
        },
        apply: (): Promise<void> => ipcRenderer.invoke(UPDATER_APPLY),
        getStatus: (): Promise<UpdaterStatusEvent | null> =>
            ipcRenderer.invoke(UPDATER_GET_STATUS),
        check: (): Promise<UpdateCheckOutcome> => ipcRenderer.invoke(UPDATER_CHECK),
    },
    probe: {
        get: (id: string, url: string, headers?: Record<string, string>): Promise<ProbeAnswer> =>
            ipcRenderer.invoke(PROBE_GET, id, url, headers),
        // Fire-and-forget: the id correlates it with a still-pending `get` in the main process's
        // `inFlight` map (probe.ts). Answering it is that handler's job, not this channel's.
        cancel: (id: string): void => ipcRenderer.send(PROBE_CANCEL, id),
    },
    menu: {
        set: (entries: AppMenuEntry[]): void => ipcRenderer.send(MENU_SET, entries),
        onCommand: (callback: (id: string) => void): (() => void) => {
            const handler = (_e: unknown, id: string) => callback(id);
            ipcRenderer.on(MENU_COMMAND, handler);
            return () => ipcRenderer.off(MENU_COMMAND, handler);
        },
        native: (role: NativeEditRole): void => ipcRenderer.send(MENU_NATIVE, role),
        state: (enabled: AppMenuState): void => ipcRenderer.send(MENU_STATE, enabled),
    },
    downloads: {
        save: (source: string | Uint8Array, path: string): Promise<void> =>
            ipcRenderer.invoke(DOWNLOADS_SAVE, source, path),
    },
    defaultApp: {
        open: (id: string, source: string | Uint8Array, name: string): Promise<void> =>
            ipcRenderer.invoke(DEFAULT_APP_OPEN, id, source, name),
        cancel: (id: string): void => ipcRenderer.send(DEFAULT_APP_CANCEL, id),
        onProgress: (callback: (id: string, copied: number) => void): (() => void) => {
            const handler = (_e: unknown, id: string, copied: number) => callback(id, copied);
            ipcRenderer.on(DEFAULT_APP_PROGRESS, handler);
            return () => ipcRenderer.off(DEFAULT_APP_PROGRESS, handler);
        },
    },
    // Google and GitHub sign-in (electron/main/ipc/sign-in.ts).
    signIn: {
        listen: (): Promise<string> => ipcRenderer.invoke(SIGN_IN_LISTEN),
        open: (url: string): Promise<string | null> => ipcRenderer.invoke(SIGN_IN_OPEN, url),
        cancel: (): void => ipcRenderer.send(SIGN_IN_CANCEL),
    },
    // This PC (electron/main/ipc/disk.ts). Main answers these only while its disk switch is on;
    // otherwise every call rejects for want of a handler, which the page reads as no disk here.
    disk: !diskServed ? undefined : {
        trashName,
        // `copyFromPath` names a file by an absolute path, which only `copyFromFile` gives.
        call: (callId: string, op: string, args: unknown): Promise<unknown> => op === 'copyFromPath'
            ? Promise.reject(new Error('Upload a picked file through copyFromFile.'))
            : ipcRenderer.invoke(DISK_CALL, callId, op, args),
        cancel: (callId: string): void => ipcRenderer.send(DISK_CANCEL, callId),
        token: (rootId: string, relPath: string, lifetime: 'fetch' | 'viewer'): Promise<string> =>
            ipcRenderer.invoke(DISK_TOKEN, rootId, relPath, lifetime),
        trash: (items: { rootId: string; path: string }[], forGood?: boolean): Promise<unknown> =>
            ipcRenderer.invoke(DISK_TRASH, items, forGood),
        showInFolder: (rootId: string, relPath: string): Promise<void> =>
            ipcRenderer.invoke(DISK_SHOW_IN_FOLDER, rootId, relPath),
        openWithDefault: (rootId: string, relPath: string): Promise<boolean> =>
            ipcRenderer.invoke(DISK_OPEN_WITH_DEFAULT, rootId, relPath),
        pins: (): Promise<unknown> => ipcRenderer.invoke(DISK_PINS),
        pin: (): Promise<unknown> => ipcRenderer.invoke(DISK_PIN),
        unpin: (id: string): Promise<void> => ipcRenderer.invoke(DISK_UNPIN, id),
        watch: (rootId: string, relPath: string): Promise<string | undefined> => ipcRenderer.invoke(DISK_WATCH, rootId, relPath),
        unwatch: (id: string): void => ipcRenderer.send(DISK_UNWATCH, id),
        dragOut: (items: { rootId: string; path: string }[]): void => ipcRenderer.send(DISK_DRAG_OUT, items),
        /** A watched folder changed; returns the unsubscribe. */
        onChanged: (listener: (id: string) => void): (() => void) => {
            const wrapped = (_event: unknown, id: string) => listener(id);
            ipcRenderer.on(DISK_CHANGED, wrapped);
            return () => { ipcRenderer.removeListener(DISK_CHANGED, wrapped); };
        },
        /** Bytes written so far by a call; returns the unsubscribe. */
        onProgress: (listener: (callId: string, bytes: number) => void): (() => void) => {
            const wrapped = (_event: unknown, callId: string, bytes: number) => listener(callId, bytes);
            ipcRenderer.on(DISK_PROGRESS, wrapped);
            return () => { ipcRenderer.removeListener(DISK_PROGRESS, wrapped); };
        },
        /** Whether a picked or dropped file is a file on this computer. */
        // Only a path main's `picked()` (ipc/disk.ts) accepts, the same rule kept here by hand: a file
        // on a share is no file here, and goes as bytes instead.
        isOnDisk: (file: File): boolean => plainPath(pathOf(file)),
        /** Copies a picked or dropped file by where it is, read here from the `File` itself. */
        copyFromFile: (callId: string, file: File, rootId: string, relPath: string): Promise<unknown> => {
            const from = pathOf(file);
            if (!from) return Promise.reject(new Error('That is not a file on this computer.'));
            return ipcRenderer.invoke(DISK_CALL, callId, 'copyFromPath', { from, rootId, path: relPath });
        },
    },
});
