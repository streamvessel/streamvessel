import { chmod, mkdir, mkdtemp, rm } from 'fs/promises';
import path from 'path';
import { Channels } from '../../shared/ipc-channels';
import { DownloadFetch, safeSegment, targetPath, writeNew } from './downloads';
import type { IpcRegistrar } from './caller';

interface AskingPage {
    sender: { send(channel: string, ...args: unknown[]): void; isDestroyed(): boolean };
}

/** Progress at most this often: the page redraws no faster. */
const PROGRESS_MS = 250;

/**
 * The only files handed to the system's default program, by extension. Security: the program is
 * picked by the extension, so one outside this list could be a program or a script that runs. It is
 * checked here because this channel must not trust the page that asks. The renderer's
 * `defaultAppName` offers the same ones; `default-app.test.ts` compares the two.
 */
export const DEFAULT_APP_EXTENSIONS: ReadonlySet<string> = new Set([
    'jpg', 'jpeg', 'jpe', 'jfif', 'pjpeg', 'pjp', 'png', 'apng', 'gif', 'webp', 'avif', 'bmp', 'ico',
    'mp4', 'm4v', 'webm', 'ogv', 'mp3', 'm4a', 'aac', 'wav', 'ogg', 'oga', 'opus', 'weba', 'flac',
    'pdf', 'txt', 'text', 'log', 'md',
]);

/** Removes the copies an earlier run left: a program may still be reading one when the app quits. */
export async function clearOpenedCopies(root: string): Promise<void> {
    await rm(root, { recursive: true, force: true });
}

/**
 * Opens a copy of a file with the system's default program for its type. The copy sits in a new
 * folder of its own under `root`, inside the app's user data rather than the shared temporary
 * folder, and is read-only, since a change to it never reaches the storage. `source` is as for
 * `downloads:save`. `id` is the page's own name for the copy: its progress carries it, and
 * `default-app:cancel` stops the copy it names. `openPath` is Electron's: it answers with why it failed, or ''.
 * `cleared` is the removal of an earlier run's copies, which a new one waits for.
 */
export function registerDefaultAppHandlers(
    ipc: IpcRegistrar,
    root: string,
    fetchImpl: DownloadFetch,
    openPath: (file: string) => Promise<string>,
    cleared: Promise<unknown> = Promise.resolve(),
): void {
    const copying = new Map<string, AbortController>();
    ipc.on(Channels.DefaultAppCancel, (_event, id: string) => copying.get(id)?.abort());

    ipc.handle(Channels.DefaultAppOpen, async ({ sender }: AskingPage, id: string, source: string | Uint8Array, name: string): Promise<void> => {
        const file = safeSegment(String(name));
        if (!DEFAULT_APP_EXTENSIONS.has(path.extname(file).slice(1).toLowerCase())) {
            throw new Error('Refusing to open a file of this type.');
        }
        const controller = new AbortController();
        const { signal } = controller;
        copying.set(id, controller);
        let reportedAt = 0;
        const onBytes = (copied: number): void => {
            const now = Date.now();
            if (now - reportedAt < PROGRESS_MS || sender.isDestroyed()) return;
            reportedAt = now;
            sender.send(Channels.DefaultAppProgress, id, copied);
        };
        let folder: string | undefined;
        try {
            await cleared;
            await mkdir(root, { recursive: true });
            // Security: `root` is the app's own folder and the prefix is fixed; nothing here is the renderer's.
            folder = await mkdtemp(path.join(root, 'copy-')); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
            const written = await writeNew(source, targetPath(folder, file), fetchImpl, { signal, onBytes });
            await chmod(written, 0o400);
            signal.throwIfAborted();
            const failure = await openPath(written);
            if (failure) throw new Error(failure);
        } catch (err) {
            if (folder) await rm(folder, { recursive: true, force: true }).catch((): undefined => undefined);
            throw err;
        } finally {
            copying.delete(id);
        }
    });
}
