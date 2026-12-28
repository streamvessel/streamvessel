import { Injectable } from '@angular/core';
import { DiskEntry, DiskFailure, DiskPage, LocalDisk, TokenLifetime } from '../local-disk';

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

    private async call<T>(op: string, args: object, signal?: AbortSignal): Promise<T> {
        signal?.throwIfAborted();
        const api = window.electronAPI.disk;
        const id = crypto.randomUUID();
        const abort = () => api.cancel(id);
        signal?.addEventListener('abort', abort, { once: true });
        try {
            return await api.call(id, op, args) as T;
        } catch (error) {
            throw diskFailureOf(error);
        } finally {
            signal?.removeEventListener('abort', abort);
        }
    }
}
