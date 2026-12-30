import { Injectable } from '@angular/core';
import { DiskEntry, DiskFailure, DiskItem, DiskPage, DiskPin, DiskSpace, LocalDisk, OnDiskBytes, TokenLifetime, TrashOutcome } from '../local-disk';

/** The most bytes one `writeChunk` carries, as main accepts (`WRITE_CHUNK_BYTES` in `electron/shared/disk.ts`). */
const WRITE_CHUNK_BYTES = 8 * 1024 * 1024;

/** The preload's disk bridge, as `electron-api.d.ts` types it. */
type DiskApi = NonNullable<NonNullable<Window['electronAPI']>['disk']>;

/** What an `invoke` rejection carries: Electron's prefix, then main's `[CODE] message`. */
const CODED = /\[([A-Z][A-Z0-9_]*)\]\s*([\s\S]*)$/;

/** The page's error for a rejection from main, with its code where main gave one. */
export function diskFailureOf(error: unknown): DiskFailure {
    const message = String((error as Error)?.message ?? error);
    const coded = CODED.exec(message);
    if (coded) return new DiskFailure(coded[1], coded[2]);
    // No handler: main serves no disk in this build.
    if (/No handler registered/.test(message)) {
        return new DiskFailure('ENOTSUP', 'This computer\'s files are not available in this version of the app.');
    }
    return new DiskFailure('EUNKNOWN', message);
}

/**
 * The disk through main (`electron/main/ipc/disk.ts`), which forwards to the disk process. An
 * `AbortSignal` cannot cross the bridge, so each call is named by an id, which `disk:cancel` sends.
 */
@Injectable()
export class DesktopLocalDisk extends LocalDisk {
    readonly available = !!window.electronAPI?.disk;
    readonly trashName = window.electronAPI?.disk?.trashName;

    roots(): Promise<string[]> {
        return this.call('roots', {});
    }

    openPage(rootId: string, path: string, foldersOnly = false, signal?: AbortSignal): Promise<DiskPage> {
        return this.call('page.open', { rootId, path, foldersOnly }, signal);
    }

    nextPage(cursor: string, signal?: AbortSignal): Promise<DiskPage> {
        return this.call('page.next', { cursor }, signal);
    }

    closePage(cursor: string): Promise<void> {
        return this.call('page.close', { cursor });
    }

    stat(rootId: string, path: string): Promise<DiskEntry | null> {
        return this.call('stat', { rootId, path });
    }

    async token(rootId: string, path: string, lifetime: TokenLifetime): Promise<string> {
        try {
            return await window.electronAPI.disk.token(rootId, path, lifetime);
        } catch (error) {
            throw diskFailureOf(error);
        }
    }

    mkdir(rootId: string, path: string): Promise<void> {
        return this.call('mkdir', { rootId, path });
    }

    rename(rootId: string, path: string, newName: string): Promise<void> {
        return this.call('rename', { rootId, path, newName });
    }

    copy(rootId: string, path: string, toRootId: string, toPath: string, move: boolean,
         onBytes?: OnDiskBytes, signal?: AbortSignal): Promise<{ size: number }> {
        return this.call('copy', { rootId, path, toRootId, toPath, move }, signal, onBytes);
    }

    async moveFolder(rootId: string, path: string, toRootId: string, toPath: string): Promise<boolean> {
        return (await this.call<{ moved: boolean }>('moveFolder', { rootId, path, toRootId, toPath })).moved;
    }

    saveUrl(url: string, rootId: string, path: string, onBytes?: OnDiskBytes, signal?: AbortSignal): Promise<{ size: number }> {
        return this.call('saveUrl', { url, rootId, path }, signal, onBytes);
    }

    isOnDisk(file: File): boolean {
        return window.electronAPI?.disk?.isOnDisk?.(file) ?? false;
    }

    copyFromFile(file: File, rootId: string, path: string, onBytes?: OnDiskBytes, signal?: AbortSignal): Promise<{ size: number }> {
        return this.tracked((api, id) => api.copyFromFile(id, file, rootId, path), signal, onBytes);
    }

    /**
     * `writeStream`, fed by `writeChunk` calls of `WRITE_CHUNK_BYTES` at most, each sent once the
     * last is on disk: the file is read a slice at a time and never whole.
     */
    async writeBlob(rootId: string, path: string, blob: Blob, mark: boolean, onBytes?: OnDiskBytes,
                    signal?: AbortSignal): Promise<{ size: number }> {
        // The caller's cancel, or a chunk that could not be read or sent, ends the stream.
        const ending = new AbortController();
        const forward = () => ending.abort(signal?.reason);
        signal?.addEventListener('abort', forward, { once: true });
        if (signal?.aborted) forward();
        let stream = '';
        // `tracked` sends synchronously, so the stream's id is known before the first chunk.
        const written = this.tracked<{ size: number }>((api, id) => {
            stream = id;
            return api.call(id, 'writeStream', { rootId, path, mark });
        }, ending.signal, onBytes);
        const feeding = (async () => {
            for (let at = 0; ; at += WRITE_CHUNK_BYTES) {
                ending.signal.throwIfAborted();
                const bytes = new Uint8Array(await blob.slice(at, at + WRITE_CHUNK_BYTES).arrayBuffer());
                const end = at + WRITE_CHUNK_BYTES >= blob.size;
                await this.call('writeChunk', { stream, bytes, end });
                if (end) return;
            }
        })().catch(error => {
            ending.abort(error);
            throw error;
        });
        // The stream failing ends the feeding too: the disk process refuses its later chunks.
        try {
            const [result] = await Promise.all([written, feeding]);
            return result;
        } finally {
            signal?.removeEventListener('abort', forward);
        }
    }

    writeBytes(rootId: string, path: string, bytes: Uint8Array, mark: boolean, signal?: AbortSignal): Promise<{ size: number }> {
        return this.call('writeBytes', { rootId, path, bytes, mark }, signal);
    }

    removeEmptied(rootId: string, paths: string[]): Promise<number> {
        return this.call('removeEmptied', { rootId, paths });
    }

    holds(rootId: string, path: string, innerRootId: string, innerPath: string): Promise<boolean> {
        return this.call('holds', { rootId, path, innerRootId, innerPath });
    }

    trashable(items: DiskItem[]): Promise<boolean[]> {
        return this.call('trashable', { items });
    }

    space(rootIds: string[]): Promise<(DiskSpace | null)[]> {
        return this.call('space', { rootIds });
    }

    trash(items: DiskItem[], forGood = false): Promise<TrashOutcome[]> {
        return this.bridged(() => window.electronAPI.disk.trash(items, forGood));
    }

    showInFolder(rootId: string, path: string): Promise<void> {
        return this.bridged(() => window.electronAPI.disk.showInFolder(rootId, path));
    }

    openWithDefault(rootId: string, path: string): Promise<boolean> {
        return this.bridged(() => window.electronAPI.disk.openWithDefault(rootId, path));
    }

    pins(): Promise<DiskPin[]> {
        return this.bridged(() => window.electronAPI.disk.pins());
    }

    pin(): Promise<DiskPin | undefined> {
        return this.bridged(() => window.electronAPI.disk.pin());
    }

    unpin(id: string): Promise<void> {
        return this.bridged(() => window.electronAPI.disk.unpin(id));
    }

    async watch(rootId: string, path: string, changed: () => void): Promise<() => void> {
        const api = window.electronAPI.disk;
        const watchers = this.watchersOf(api);
        const id = await this.bridged(() => api.watch(rootId, path));
        if (!id) return () => undefined;
        watchers.set(id, changed);
        return () => {
            if (watchers.delete(id)) api.unwatch(id);
        };
    }

    dragOut(items: DiskItem[]): boolean {
        const api = window.electronAPI?.disk;
        api?.dragOut(items);
        return !!api;
    }

    /** One listener for every watched folder, by watch id. */
    private watchers?: Map<string, () => void>;

    private watchersOf(api: DiskApi): Map<string, () => void> {
        if (!this.watchers) {
            const watchers = this.watchers = new Map<string, () => void>();
            api.onChanged(id => watchers.get(id)?.());
        }
        return this.watchers;
    }

    private async bridged<T>(send: () => Promise<T>): Promise<T> {
        try {
            return await send();
        } catch (error) {
            throw diskFailureOf(error);
        }
    }

    private call<T>(op: string, args: object, signal?: AbortSignal, onBytes?: OnDiskBytes): Promise<T> {
        return this.tracked((api, id) => api.call(id, op, args), signal, onBytes);
    }

    /** One call by its id: cancelled with `signal`, its bytes reported to `onBytes`. */
    private async tracked<T>(send: (api: DiskApi, id: string) => Promise<unknown>,
                             signal?: AbortSignal, onBytes?: OnDiskBytes): Promise<T> {
        signal?.throwIfAborted();
        const api = window.electronAPI.disk;
        const id = crypto.randomUUID();
        const abort = () => api.cancel(id);
        signal?.addEventListener('abort', abort, { once: true });
        if (onBytes) this.progressOf(api).set(id, onBytes);
        try {
            return await send(api, id) as T;
        } catch (error) {
            throw diskFailureOf(error);
        } finally {
            this.progress?.delete(id);
            signal?.removeEventListener('abort', abort);
        }
    }

    /** One listener for every call's bytes, by call id, rather than one listener per call. */
    private progress?: Map<string, OnDiskBytes>;

    private progressOf(api: DiskApi): Map<string, OnDiskBytes> {
        if (!this.progress) {
            const progress = this.progress = new Map<string, OnDiskBytes>();
            api.onProgress((callId, bytes) => progress.get(callId)?.(bytes));
        }
        return this.progress;
    }
}
