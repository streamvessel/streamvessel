import type { UpdateCheckOutcome } from '../update-channel';
import type { DiskItem, DiskPin, TokenLifetime, TrashOutcome } from '../local-disk';

export interface ElectronAPI {
    storage: {
        get<T>(key: string): Promise<T | undefined>;
        set(key: string, value: unknown): Promise<void>;
        remove(key: string): Promise<void>;
        getAllWithPrefix(prefix: string): Promise<Record<string, unknown>>;
        onChanged(callback: (event: { key: string; value: unknown }) => void): () => void;
    };
    runtime: {
        version: string;
        /** False when safeStorage was unavailable and storage.json is written in plain text. */
        storageEncrypted: boolean;
    };
    updater: {
        onStatus(callback: (event: UpdaterStatusEvent) => void): () => void;
        apply(): Promise<void>;
        // Last status latched by the main process, for the window that
        // subscribes after the event already fired. Null if none yet.
        getStatus(): Promise<UpdaterStatusEvent | null>;
        check(): Promise<UpdateCheckOutcome>;
    };
    probe: {
        get(id: string, url: string, headers?: Record<string, string>): Promise<ProbeAnswer>;
        cancel(id: string): void;
    };
    menu: {
        set(entries: AppMenuEntry[]): void;
        onCommand(callback: (id: string) => void): () => void;
        native(role: NativeEditRole): void;
        state(enabled: AppMenuState): void;
    };
    downloads: {
        /**
         * Saves into the user's Downloads folder at a relative '/' path, numbering the name when a
         * file is already there. `source` is an http(s) link the main process fetches, or the bytes
         * of what only the renderer holds (a `blob:` link means nothing to the main process).
         */
        save(source: string | Uint8Array, path: string): Promise<void>;
    };
    defaultApp: {
        /** Opens a read-only copy with the system's default program; `source` is as for `downloads.save`. */
        open(id: string, source: string | Uint8Array, name: string): Promise<void>;
        cancel(id: string): void;
        onProgress(callback: (id: string, copied: number) => void): () => void;
    };
    /** Google and GitHub sign-in in the system browser (`electron/main/ipc/sign-in.ts`). */
    signIn: {
        /** Starts listening on this computer; the address the server sends the browser back to. */
        listen(): Promise<string>;
        /** Opens the browser, and answers with the address it came back to, or null once given up. */
        open(url: string): Promise<string | null>;
        cancel(): void;
    };
    /** This PC (`electron/main/ipc/disk.ts`): absent handlers reject while main serves no disk. */
    disk?: {
        /** Where Delete moves things here, as main words it: 'the Recycle Bin', 'the Trash'. */
        trashName: string;
        call(callId: string, op: string, args: unknown): Promise<unknown>;
        cancel(callId: string): void;
        token(rootId: string, relPath: string, lifetime: TokenLifetime): Promise<string>;
        trash(items: DiskItem[], forGood?: boolean): Promise<TrashOutcome[]>;
        showInFolder(rootId: string, relPath: string): Promise<void>;
        openWithDefault(rootId: string, relPath: string): Promise<boolean>;
        pins(): Promise<DiskPin[]>;
        pin(): Promise<DiskPin | undefined>;
        unpin(id: string): Promise<void>;
        watch(rootId: string, relPath: string): Promise<string | undefined>;
        unwatch(id: string): void;
        dragOut(items: DiskItem[]): void;
        onChanged(listener: (id: string) => void): () => void;
        /** Bytes a call has written so far; returns the unsubscribe. */
        onProgress(listener: (callId: string, bytes: number) => void): () => void;
        /** Whether a picked or dropped file is a file on this computer. */
        isOnDisk(file: File): boolean;
        /** `copyFromPath`, by where the preload finds `file`: the page never names a path. */
        copyFromFile(callId: string, file: File, rootId: string, relPath: string): Promise<unknown>;
    };
}

// NOTE: keep in sync with `electron/shared/ipc-channels.ts`.
// The renderer can't import from `electron/`, so this type is duplicated.
export type UpdaterStatusEvent =
    | { state: 'checking' }
    | { state: 'available'; version: string; manual?: true }
    | { state: 'downloaded'; version: string }
    | { state: 'error'; message: string; during: 'check' | 'download' };

// NOTE: keep in sync with `electron/shared/ipc-channels.ts` and `electron/main/ipc/probe.ts`.
// The renderer can't import from `electron/`, so this type is duplicated.
export interface ProbeAnswer {
    status: number;
    etag?: string;
    contentRange?: string;
    contentType?: string;
    failure?: 'blocked' | 'timeout' | 'network';
}

// NOTE: keep in sync with `electron/shared/ipc-channels.ts`.
export type AppMenuName = 'file' | 'edit' | 'view' | 'help';

export type AppMenuEntry =
    | { menu: AppMenuName; separator: true }
    | { menu: AppMenuName; id: string; label: string; accelerator?: string };

export type NativeEditRole = 'copy' | 'cut' | 'paste' | 'selectAll';

/** Which of the page's entries can run now, by id; an entry left out keeps its last state. */
export type AppMenuState = Record<string, boolean>;

declare global {
    interface Window {
        electronAPI?: ElectronAPI;
    }
}
