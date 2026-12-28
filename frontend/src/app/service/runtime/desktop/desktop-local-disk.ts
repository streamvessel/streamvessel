import { Injectable } from '@angular/core';
import { DiskEntry, DiskFailure, DiskItem, DiskPage, LocalDisk, OnDiskBytes, TokenLifetime, TrashOutcome } from '../local-disk';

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

    saveUrl(url: string, rootId: string, path: string, onBytes?: OnDiskBytes, signal?: AbortSignal): Promise<{ size: number }> {
        return this.call('saveUrl', { url, rootId, path }, signal, onBytes);
    }

    isOnDisk(file: File): boolean {
        return window.electronAPI?.disk?.isOnDisk?.(file) ?? false;
    }

    copyFromFile(file: File, rootId: string, path: string, onBytes?: OnDiskBytes, signal?: AbortSignal): Promise<{ size: number }> {
        return this.tracked((api, id) => api.copyFromFile(id, file, rootId, path), signal, onBytes);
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

    trash(items: DiskItem[]): Promise<TrashOutcome[]> {
        return this.bridged(() => window.electronAPI.disk.trash(items));
    }

    showInFolder(rootId: string, path: string): Promise<void> {
        return this.bridged(() => window.electronAPI.disk.showInFolder(rootId, path));
    }

    openWithDefault(rootId: string, path: string): Promise<boolean> {
        return this.bridged(() => window.electronAPI.disk.openWithDefault(rootId, path));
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
