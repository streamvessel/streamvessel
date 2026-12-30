import path from 'path';
import { Channels } from '../../shared/ipc-channels';
import { DISK_OPS, DiskItem, DiskOp, DiskPin, TokenLifetime, TrashOutcome, WRITE_CHUNK_BYTES } from '../../shared/disk';
import type { IpcRegistrar } from './caller';
import { DiskError, DiskHost } from '../disk/disk-host';
import { isCanonicalRelPath, isDriveRootId, pathHolds, Place, resolveIn, rootPath } from '../disk/disk-paths';
import { ReadTokens } from '../disk/read-tokens';
import { windowsNameProblem, windowsPathProblem } from '../disk/windows-names';
import { AskNatively, deleteForGood, DiskShellDeps, openWithDefault, trashOrAsk } from '../disk/disk-shell';
import { DiskPins, isPinId } from '../disk/disk-pins';
import { FolderWatches } from '../disk/disk-watch';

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
    pins: DiskPins;
    /** Main's own folder picker; undefined when cancelled. */
    pickFolder(): Promise<string | undefined>;
    watches: FolderWatches;
    /** `webContents.startDrag` on the page that asked. */
    dragOut(sender: DiskCaller, files: string[]): void;
    /** Electron's `shell` and a native dialog, reached when a call needs them. */
    shell: {
        trashItem(file: string): Promise<void>;
        showItemInFolder(file: string): void;
        openPath(file: string): Promise<string>;
    };
    ask: AskNatively;
}

/** A letter each, A to Z: the most drives one `space` call names. */
const MAX_DRIVES = 26;

/** Most items one `disk:trash` takes; the page sends a larger delete in batches of this. */
export const TRASH_BATCH = 1000;

function refuse(message: string): never {
    throw new DiskError('EINVAL', message);
}

/** Why the shell is not given a name it would read as another (a trailing dot or space). */
const SHELL_NAME = 'Windows cannot open this name. Rename it first.';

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
 * - `disk:pins()`, `disk:pin()`, `disk:unpin(id)`: pins by id and name, added only through main's picker.
 * - `disk:watch(rootId, relPath)`, `disk:unwatch(id)`: a folder a pane shows, told on `disk:changed`.
 * - `disk:dragOut(items)`: an OS drag of these rows; main finds the paths.
 */

export function registerDiskHandlers(ipc: IpcRegistrar, deps: DiskDeps): void {
    const calls = new Map<string, number>();
    /** Which of `calls` are a `writeStream`: a chunk is taken for those alone. */
    const streams = new Set<string>();
    const watched = new Set<number>();
    const callKey = (sender: DiskCaller, callId: unknown) => `${sender.id}:${String(callId)}`;
    // One `disk:trash` at a time, so two batches never show their native dialogs at once.
    let trashing: Promise<unknown> = Promise.resolve();

    /** A page that reloads, navigates or closes holds none of its tokens and waits on none of its calls. */
    const watch = (sender: DiskCaller): void => {
        if (watched.has(sender.id)) return;
        watched.add(sender.id);
        const gone = () => {
            deps.tokens.pageGone(sender.id);
            deps.watches.pageGone(sender.id);
            const prefix = `${sender.id}:`;
            for (const [key, id] of calls) {
                if (key.startsWith(prefix)) deps.host.cancel(id);
            }
        };
        sender.on('did-navigate', gone);
        sender.on('destroyed', () => {
            gone();
            watched.delete(sender.id);
        });
    };

    const roots = (): Place[] => [...deps.places(), ...deps.pins.places()];

    /** `known`: the roots, read once by a caller that resolves many items. */
    const where = (rootId: unknown, relPath: unknown, known = roots()): string => {
        const base = typeof rootId === 'string' ? rootPath(rootId, known, deps.platform) : undefined;
        if (base === undefined) refuse('There is no such place on this computer.');
        if (!isCanonicalRelPath(relPath)) refuse('That is not a path on this computer.');
        return resolveIn(base, relPath, deps.platform);
    };

    /** Where a write would create `relPath`: every name in it must be one Windows can keep. */
    const target = (rootId: unknown, relPath: unknown): string => {
        const file = where(rootId, relPath);
        const problem = windowsPathProblem(relPath as string);
        if (problem) throw new DiskError('EBADNAME', problem);
        return file;
    };

    /** A file the person picked or dropped: an absolute path the preload read from a `File`. */
    const picked = (from: unknown): string => {
        if (typeof from !== 'string' || from.includes('\0') || from.length > 32_000) refuse('That is not a file on this computer.');
        const win = deps.platform === 'win32';
        const absolute = win ? path.win32.isAbsolute(from) : path.posix.isAbsolute(from);
        // A drive's path on Windows: a share (`\\host\…`, a sign-in to any host) or a device path
        // (`\\?\`, `\\.\`) is no file the person picked here, nor is a path that climbs.
        const drive = !win || /^[A-Za-z]:[\\/]/.test(from);
        const climbs = from.split(win ? /[\\/]/ : /\//).includes('..');
        if (!absolute || !drive || climbs) refuse('That is not a file on this computer.');
        return from;
    };

    /**
     * A path the shell is given: on Windows it drops a name's trailing dot or space, which Node
     * keeps, so the shell would open or trash another file than the one checked.
     */
    const forShell = (rootId: unknown, relPath: unknown, known = roots()): string => {
        const file = where(rootId, relPath, known);
        if (deps.platform === 'win32' && windowsPathProblem(relPath as string)) {
            throw new DiskError('EBADNAME', SHELL_NAME);
        }
        return file;
    };

    /** What a delete names, each a path the shell may be given, or the refusal of a name it would misread. */
    const toTrash = (items: unknown): (string | DiskError)[] => {
        if (!Array.isArray(items) || items.length === 0 || items.length > TRASH_BATCH) refuse('Name what to delete.');
        const known = roots();
        return (items as DiskItem[]).map(item => {
            if (!item || item.path === '') refuse('A place on this computer cannot be deleted.');
            try {
                return forShell(item.rootId, item.path, known);
            } catch (error) {
                if (error instanceof DiskError && error.code === 'EBADNAME') return error;
                throw error;
            }
        });
    };

    const progressTo = (sender: DiskCaller, callId: unknown) => (bytes: number) => {
        if (!sender.isDestroyed()) sender.send(Channels.DiskProgress, callId, bytes);
    };

    ipc.on(Channels.DiskCancel, ({ sender }: { sender: DiskCaller }, callId: unknown) => {
        const id = calls.get(callKey(sender, callId));
        if (id !== undefined) deps.host.cancel(id);
    });

    ipc.handle(Channels.DiskCall, async ({ sender }: { sender: DiskCaller }, callId: unknown, op: unknown, args: unknown): Promise<unknown> => {
        if (!DISK_OPS.includes(op as DiskOp)) refuse('Unknown disk operation.');
        const a = (args ?? {}) as Record<string, unknown>;
        if (op === 'holds') {
            return pathHolds(where(a.rootId, a.path), where(a.innerRootId, a.innerPath), deps.platform);
        }
        if (op === 'roots') {
            // Pins are listed unread, after the drives: a share that is down would stall the list.
            watch(sender);
            const listed = await deps.host.call('roots', { places: deps.places() });
            return [...listed, ...deps.pins.places().map(pin => pin.id)];
        }
        if (op === 'space') {
            // Drives alone, by id: the page never names a path, and a folder's volume is a drive's.
            if (!Array.isArray(a.rootIds) || a.rootIds.length > MAX_DRIVES) refuse('Name the drives.');
            const paths = (a.rootIds as unknown[]).map(id => isDriveRootId(id) ? rootPath(id, [], deps.platform) : undefined);
            const asked = paths.filter((at): at is string => at !== undefined);
            const read = asked.length ? await deps.host.call('space', { paths: asked }) : [];
            let at = 0;
            return paths.map(drive => drive === undefined ? null : read[at++] ?? null);
        }
        if (op === 'trashable') {
            // Asked as `disk:trash` will check them: a name the shell would misread is never taken.
            const checked = toTrash(a.items);
            const files = checked.filter((file): file is string => typeof file === 'string');
            const verdicts = files.length ? await deps.host.call('binCheck', { paths: files }) : [];
            let at = 0;
            return checked.map(file => typeof file === 'string' && verdicts[at++].trash);
        }
        watch(sender);
        const key = callKey(sender, callId);
        let started: { id: number; result: Promise<unknown> };
        switch (op as DiskOp) {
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
            case 'mkdir':
                started = deps.host.start('mkdir', { path: target(a.rootId, a.path) });
                break;
            case 'rename': {
                if (typeof a.newName !== 'string') refuse('A new name is needed.');
                const problem = windowsNameProblem(a.newName);
                if (problem) throw new DiskError('EBADNAME', problem);
                const from = where(a.rootId, a.path);
                const id = a.path as string;
                if (id === '') refuse('A place on this computer cannot be renamed.');
                const folder = id.endsWith('/');
                const segments = (folder ? id.slice(0, -1) : id).split('/');
                segments[segments.length - 1] = a.newName;
                const to = where(a.rootId, segments.join('/') + (folder ? '/' : ''));
                started = deps.host.start('rename', { from, to });
                break;
            }
            case 'copy':
                started = deps.host.start('copy', {
                    from: where(a.rootId, a.path),
                    to: target(a.toRootId, a.toPath),
                    move: a.move === true,
                }, undefined, progressTo(sender, callId));
                break;
            case 'moveFolder':
                // Folders alone, and never a place itself: a root is no folder to move.
                if (typeof a.path !== 'string' || !a.path.endsWith('/') || typeof a.toPath !== 'string' || !a.toPath.endsWith('/')) {
                    refuse('That is not a folder on this computer.');
                }
                started = deps.host.start('moveFolder', { from: where(a.rootId, a.path), to: target(a.toRootId, a.toPath) });
                break;
            case 'saveUrl':
                if (typeof a.url !== 'string') refuse('That is not a link.');
                started = deps.host.start('saveUrl', { url: a.url, to: target(a.rootId, a.path) },
                    undefined, progressTo(sender, callId));
                break;
            case 'copyFromPath':
                started = deps.host.start('copyFromPath', { from: picked(a.from), to: target(a.rootId, a.path) },
                    undefined, progressTo(sender, callId));
                break;
            case 'writeStream':
                started = deps.host.start('writeStream', { to: target(a.rootId, a.path), mark: a.mark !== false },
                    undefined, progressTo(sender, callId));
                streams.add(key);
                break;
            case 'writeChunk': {
                if (!(a.bytes instanceof Uint8Array) || a.bytes.byteLength > WRITE_CHUNK_BYTES) refuse('There are no bytes to write.');
                // Only this page's own running write: a stream is named by the page's call id.
                const streamKey = callKey(sender, a.stream);
                const stream = streams.has(streamKey) ? calls.get(streamKey) : undefined;
                if (stream === undefined) refuse('That write has ended.');
                started = deps.host.start('writeChunk', { stream, bytes: a.bytes, end: a.end === true });
                break;
            }
            case 'writeBytes':
                if (!(a.bytes instanceof Uint8Array)) refuse('There are no bytes to write.');
                started = deps.host.start('writeBytes', { to: target(a.rootId, a.path), bytes: a.bytes, mark: a.mark !== false });
                break;
            case 'removeEmptied':
                if (!Array.isArray(a.paths)) refuse('No folders named.');
                started = deps.host.start('removeEmptied', {
                    // A folder only: a move empties folders, and only an empty one is removed.
                    paths: a.paths.map(id => {
                        if (typeof id !== 'string' || !id.endsWith('/')) refuse('That is not a folder on this computer.');
                        return where(a.rootId, id);
                    }),
                });
                break;
        }
        calls.set(key, started.id);
        try {
            return await started.result;
        } finally {
            calls.delete(key);
            streams.delete(key);
        }
    });

    ipc.handle(Channels.DiskToken, async ({ sender }: { sender: DiskCaller }, rootId: unknown, relPath: unknown, lifetime: unknown): Promise<string> => {
        if (lifetime !== 'fetch' && lifetime !== 'viewer') refuse('Unknown token lifetime.');
        // A file has one id: `a.txt/` names a folder, so it is no file to read.
        if (typeof relPath === 'string' && (relPath === '' || relPath.endsWith('/'))) refuse('That is not a file on this computer.');
        const file = where(rootId, relPath);
        const found = await deps.host.call('stat', { path: file });
        if (found?.kind !== 'file') throw new DiskError('ENOENT', 'This file is no longer there.');
        watch(sender);
        return deps.tokens.mint(sender.id, { rootId: rootId as string, relPath: relPath as string }, lifetime as TokenLifetime);
    });

    const shellDeps: DiskShellDeps = {
        trashItem: file => deps.shell.trashItem(file),
        openPath: file => deps.shell.openPath(file),
        ask: deps.ask,
        binCheck: paths => deps.host.call('binCheck', { paths }),
        exists: async file => (await deps.host.call('stat', { path: file })) !== null,
        remove: paths => deps.host.call('remove', { paths }),
        platform: deps.platform,
    };

    /**
     * `disk:trash(items, forGood)`: to the Recycle Bin, or, for what it will not take, deleted for
     * good only after the native dialog's yes (`disk-shell.ts`). `forGood` skips the bin (Delete
     * permanently) and asks in the same dialog. The page has no channel that deletes
     * for good without that dialog.
     */
    ipc.handle(Channels.DiskTrash, async (_event: unknown, items: unknown, forGood?: unknown): Promise<TrashOutcome[]> => {
        const checked = toTrash(items);
        const files = checked.filter((file): file is string => typeof file === 'string');
        const run = trashing.then(async () => {
            const send = forGood === true ? deleteForGood : trashOrAsk;
            const asked = files.length ? await send(files, shellDeps) : [];
            let at = 0;
            return checked.map((file): TrashOutcome => typeof file === 'string'
                ? asked[at++]
                : { outcome: 'kept', reason: SHELL_NAME });
        });
        trashing = run.catch((): undefined => undefined);
        return run;
    });

    ipc.handle(Channels.DiskPins, async (): Promise<DiskPin[]> => deps.pins.list());

    ipc.handle(Channels.DiskPin, async (): Promise<DiskPin | undefined> => {
        const folder = await deps.pickFolder();
        if (folder === undefined) return undefined;
        try {
            return deps.pins.add(folder);
        } catch (error) {
            throw new DiskError('EINVAL', error instanceof Error ? error.message : String(error));
        }
    });

    ipc.handle(Channels.DiskUnpin, async (_event: unknown, id: unknown): Promise<void> => {
        if (!isPinId(id) || !deps.pins.remove(id)) refuse('That folder is not pinned.');
    });

    ipc.handle(Channels.DiskWatch, async ({ sender }: { sender: DiskCaller }, rootId: unknown, relPath: unknown): Promise<string | undefined> => {
        if (typeof relPath !== 'string' || (relPath !== '' && !relPath.endsWith('/'))) refuse('That is not a folder on this computer.');
        const folder = where(rootId, relPath);
        watch(sender);
        return deps.watches.start(sender.id, folder, id => {
            if (!sender.isDestroyed()) sender.send(Channels.DiskChanged, id);
        });
    });

    ipc.on(Channels.DiskUnwatch, ({ sender }: { sender: DiskCaller }, id: unknown) => {
        if (typeof id === 'string') deps.watches.stop(sender.id, id);
    });

    // Fire and forget: the OS drag must start while the button is down, and the page has already
    // cancelled its own, so a refusal has no one to tell.
    ipc.on(Channels.DiskDragOut, ({ sender }: { sender: DiskCaller }, items: unknown) => {
        let files: string[];
        try {
            if (!Array.isArray(items) || items.length === 0 || items.length > TRASH_BATCH) refuse('Name what to drag.');
            const known = roots();
            files = (items as DiskItem[]).map(item => {
                // A drop would copy the whole of Home or a drive.
                if (!item || item.path === '') refuse('A place on this computer cannot be dragged.');
                return forShell(item.rootId, item.path, known);
            });
        } catch {
            return;
        }
        deps.dragOut(sender, files);
    });

    ipc.handle(Channels.DiskShowInFolder, async (_event: unknown, rootId: unknown, relPath: unknown): Promise<void> => {
        deps.shell.showItemInFolder(forShell(rootId, relPath));
    });

    ipc.handle(Channels.DiskOpenWithDefault, async (_event: unknown, rootId: unknown, relPath: unknown): Promise<boolean> => {
        const file = forShell(rootId, relPath);
        const found = await deps.host.call('stat', { path: file });
        if (!found) throw new DiskError('ENOENT', 'This file is no longer there.');
        return openWithDefault(file, found.kind === 'folder', shellDeps);
    });
}
