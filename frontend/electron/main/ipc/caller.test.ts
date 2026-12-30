import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'events';
import { Channels } from '../../shared/ipc-channels';
import { guardIpcMain, rendererCaller } from './caller';
import { registerStorageHandlers } from './storage';
import { registerUpdaterHandlers } from './updater';
import { registerProbeHandlers } from './probe';
import { registerDownloadsHandlers } from './downloads';
import { registerDefaultAppHandlers } from './default-app';
import { registerSignInHandlers } from './sign-in';
import { registerMenuHandlers } from '../menu';
import { registerDiskHandlers } from './disk';
import { DiskHost, DiskReply, DiskRequest } from '../disk/disk-host';
import { ReadTokens } from '../disk/read-tokens';
import { DiskPins } from '../disk/disk-pins';
import { FolderWatches } from '../disk/disk-watch';

const INDEX = '/opt/Stream Vessel/resources/app.asar/dist/electron/index.html';
const INDEX_URL = 'file:///opt/Stream%20Vessel/resources/app.asar/dist/electron/index.html';

/** What Electron hands a listener: the frame that sent the message and the webContents it is in. */
interface FakeEvent {
    sender: { mainFrame: object };
    senderFrame: { url: string } | null;
    returnValue?: unknown;
}

const mainFrame = { url: `${INDEX_URL}#/s3-explorer` };
const fromPage = (): FakeEvent => ({ sender: { mainFrame }, senderFrame: mainFrame });

/** Every caller the check must turn away. */
const STRANGERS: Record<string, () => FakeEvent> = {
    // A sandboxed viewer frame or anything else inside the page: spike 1 saw origin null.
    'another frame': () => ({ sender: { mainFrame }, senderFrame: { url: 'sv-viewer://pdf/viewer.html' } }),
    'a subframe on the page\'s own URL': () => ({ sender: { mainFrame }, senderFrame: { url: INDEX_URL } }),
    // Electron reports null for a frame that navigated away or was destroyed before the message landed.
    'no frame': () => ({ sender: { mainFrame }, senderFrame: null }),
    'another path in the bundle': () => {
        const frame = { url: 'file:///opt/Stream%20Vessel/resources/app.asar/dist/electron/other.html' };
        return { sender: { mainFrame: frame }, senderFrame: frame };
    },
    'a file outside the bundle': () => {
        const frame = { url: 'file:///home/ann/Downloads/index.html' };
        return { sender: { mainFrame: frame }, senderFrame: frame };
    },
    'a remote page': () => {
        const frame = { url: 'https://attacker.example/index.html' };
        return { sender: { mainFrame: frame }, senderFrame: frame };
    },
};

/** Records what is registered on it, as `ipcMain` would, so the test can call each listener. */
class FakeIpcMain {
    handlers = new Map<string, (event: unknown, ...args: any[]) => any>();
    listeners = new Map<string, (event: unknown, ...args: any[]) => void>();
    handle(channel: string, fn: (event: unknown, ...args: any[]) => any) { this.handlers.set(channel, fn); }
    on(channel: string, fn: (event: unknown, ...args: any[]) => void) { this.listeners.set(channel, fn); }
}

/** Counts every call the handlers make into what they were given. */
class Effects {
    calls: string[] = [];
    record = (name: string) => (..._args: unknown[]): any => {
        this.calls.push(name);
        return undefined;
    };
}

function registerAll(ipcMain: FakeIpcMain, effects: Effects, refusals: string[]) {
    const guarded = guardIpcMain(ipcMain, rendererCaller(INDEX, 'linux'), message => refusals.push(message));
    const kv = Object.assign(new EventEmitter(), {
        get: effects.record('kv.get'),
        set: effects.record('kv.set'),
        remove: effects.record('kv.remove'),
        getAllWithPrefix: effects.record('kv.getAllWithPrefix'),
    });
    const updater = Object.assign(new EventEmitter(), {
        currentVersion: { version: '0.1.0' },
        allowPrerelease: false,
        quitAndInstall: effects.record('updater.quitAndInstall'),
        checkForUpdatesAndNotify: async () => undefined,
        checkForUpdates: async () => { effects.calls.push('updater.checkForUpdates'); return null; },
    });
    const noWindows = { getAllWindows: (): any[] => [], getFocusedWindow: (): any => null };
    const nativeContents = {
        copy: effects.record('copy'), cut: effects.record('cut'),
        paste: effects.record('paste'), selectAll: effects.record('selectAll'),
    };
    const Menu = {
        buildFromTemplate: (template: unknown[]) => ({ template, getMenuItemById: (): any => null }),
        setApplicationMenu: effects.record('Menu.setApplicationMenu'),
    };

    registerStorageHandlers(kv as any, guarded, noWindows);
    registerUpdaterHandlers(updater as any, guarded, noWindows, 60_000);
    registerProbeHandlers(guarded, (async () => { effects.calls.push('probe fetch'); throw new Error('no'); }) as any);
    registerDownloadsHandlers(
        guarded,
        () => { effects.calls.push('downloadsDir'); return '/nonexistent'; },
        async () => { effects.calls.push('download fetch'); throw new Error('no'); },
    );
    // The removal of old copies, which every open waits for, stands in for the handler's first step;
    // it fails, so nothing is written to the disk.
    const cleared = { then: (_resolve: unknown, reject: (err: Error) => void) => { effects.calls.push('default-app cleared'); reject(new Error('no')); } };
    registerDefaultAppHandlers(
        guarded,
        '/nonexistent',
        async () => { effects.calls.push('default-app fetch'); throw new Error('no'); },
        async () => { effects.calls.push('openPath'); return 'no'; },
        cleared as any,
    );
    registerSignInHandlers(guarded, {
        openExternal: async () => { effects.calls.push('openExternal'); },
        showApp: effects.record('showApp'),
    });
    registerMenuHandlers({
        ipc: guarded, Menu: Menu as any, BrowserWindow: noWindows,
        focusedWebContents: () => nativeContents, platform: 'linux', isPackaged: true, openWindow: () => undefined,
    });
    // The disk process, which fails every call it is handed.
    const diskProcess = Object.assign(new EventEmitter(), {
        postMessage(message: DiskRequest) {
            effects.calls.push('disk process');
            if ('op' in message) {
                queueMicrotask(() => diskProcess.emit('message', { id: message.id, error: { code: 'ENOENT', message: 'no' } } as DiskReply));
            }
        },
    });
    registerDiskHandlers(guarded, {
        host: new DiskHost(() => diskProcess),
        tokens: new ReadTokens(),
        places: () => [{ id: 'home', path: '/nonexistent' }],
        pins: {
            places: () => [],
            list: () => { effects.calls.push('pins.list'); return []; },
            add: () => { effects.calls.push('pins.add'); return { id: 'pin-abcdefghij', name: 'x' }; },
            remove: () => { effects.calls.push('pins.remove'); return false; },
        } as unknown as DiskPins,
        pickFolder: async () => { effects.calls.push('pickFolder'); return undefined; },
        dragOut: () => { effects.calls.push('startDrag'); },
        watches: new FolderWatches({
            watch: () => { effects.calls.push('fs.watch'); return { close: () => undefined }; },
            isNetwork: async () => false,
            setTimeout: () => undefined,
            clearTimeout: () => undefined,
        }),
        platform: 'linux',
        shell: {
            trashItem: async () => { effects.calls.push('trashItem'); },
            showItemInFolder: () => { effects.calls.push('showItemInFolder'); },
            openPath: async () => { effects.calls.push('openPath'); return ''; },
        },
        ask: async () => { effects.calls.push('dialog'); return { response: 1 }; },
    });
}

/** Arguments a handler would act on, so a listener let through is seen to do something. */
const ARGS: Record<string, unknown[]> = {
    [Channels.StorageGet]: ['k'],
    [Channels.StorageSet]: ['k', 'v'],
    [Channels.StorageRemove]: ['k'],
    [Channels.StorageGetAll]: ['p'],
    [Channels.ProbeGet]: ['id', 'https://bucket.example/x'],
    [Channels.ProbeCancel]: ['id'],
    [Channels.DownloadsSave]: ['https://bucket.example/x', 'x.txt'],
    [Channels.DefaultAppOpen]: ['id', 'https://bucket.example/x', 'x.pdf'],
    [Channels.DefaultAppCancel]: ['id'],
    [Channels.SignInOpen]: ['https://sv.example/be/oauth2/authorization/google'],
    [Channels.MenuSet]: [[{ menu: 'file', id: 'x', label: 'X' }]],
    [Channels.MenuState]: [{ x: true }],
    [Channels.MenuNative]: ['copy'],
    [Channels.DiskCall]: ['call-1', 'stat', { rootId: 'home', path: 'a.txt' }],
    [Channels.DiskToken]: ['home', 'a.txt', 'fetch'],
    [Channels.DiskCancel]: ['call-1'],
    [Channels.DiskTrash]: [[{ rootId: 'home', path: 'a.txt' }]],
    [Channels.DiskShowInFolder]: ['home', 'a.txt'],
    [Channels.DiskOpenWithDefault]: ['home', 'a.txt'],
    [Channels.DiskPins]: [],
    [Channels.DiskPin]: [],
    [Channels.DiskUnpin]: ['pin-abcdefghij'],
    [Channels.DiskWatch]: ['home', ''],
    [Channels.DiskUnwatch]: ['watch-1'],
    [Channels.DiskDragOut]: [[{ rootId: 'home', path: 'a.txt' }]],
};

/** The channels main sends to the page rather than answers on. */
const TO_THE_PAGE = new Set<string>([Channels.StorageChanged, Channels.UpdaterStatus, Channels.MenuCommand, Channels.DefaultAppProgress, Channels.DiskProgress, Channels.DiskChanged]);

describe('guardIpcMain with rendererCaller, over every handler', () => {
    let ipcMain: FakeIpcMain;
    let effects: Effects;
    let refusals: string[];

    beforeEach(() => {
        ipcMain = new FakeIpcMain();
        effects = new Effects();
        refusals = [];
        registerAll(ipcMain, effects, refusals);
        // Registration itself sets the first, empty menu.
        effects.calls.length = 0;
    });

    // The list below is what the rest of this file proves refuses strangers; a channel that is
    // registered somewhere this test does not see would be outside it.
    it('covers every channel the page can call', () => {
        const registered = [...ipcMain.handlers.keys(), ...ipcMain.listeners.keys()].sort();
        const callable = Object.values(Channels).filter(channel => !TO_THE_PAGE.has(channel)).sort();
        assert.deepEqual(registered, callable);
    });

    for (const [who, event] of Object.entries(STRANGERS)) {
        it(`refuses an invoke from ${who}, before the handler runs`, async () => {
            for (const [channel, handler] of ipcMain.handlers) {
                await assert.rejects(
                    async () => handler(event(), ...(ARGS[channel] ?? [])),
                    /Refused/,
                    `${channel} answered ${who}`,
                );
            }
            assert.deepEqual(effects.calls, []);
            assert.equal(refusals.length, ipcMain.handlers.size);
        });

        it(`ignores a send from ${who}, answering a synchronous one with nothing`, () => {
            for (const [channel, listener] of ipcMain.listeners) {
                const sent = event();
                sent.returnValue = 'unset';
                assert.doesNotThrow(() => listener(sent, ...(ARGS[channel] ?? [])), `${channel} threw for ${who}`);
                assert.equal(sent.returnValue, undefined, `${channel} answered ${who}`);
            }
            assert.deepEqual(effects.calls, []);
            assert.equal(refusals.length, ipcMain.listeners.size);
        });
    }

    it('lets the page itself through, on every channel', async () => {
        for (const [channel, handler] of ipcMain.handlers) {
            // The fakes behind probe and downloads fail; what matters is that they were reached.
            await Promise.resolve(handler(fromPage(), ...(ARGS[channel] ?? []))).catch((): undefined => undefined);
        }
        for (const [channel, listener] of ipcMain.listeners) {
            listener(fromPage(), ...(ARGS[channel] ?? []));
        }
        assert.deepEqual(refusals, []);
        for (const reached of ['kv.get', 'kv.set', 'kv.remove', 'kv.getAllWithPrefix', 'updater.quitAndInstall',
            'updater.checkForUpdates', 'probe fetch', 'downloadsDir', 'default-app cleared', 'Menu.setApplicationMenu', 'copy', 'disk process',
            'pins.list', 'pickFolder', 'pins.remove', 'fs.watch', 'startDrag']) {
            assert.ok(effects.calls.includes(reached), `${reached} was not reached`);
        }
    });


    it('names the channel and the caller in what it logs, never the arguments', async () => {
        await assert.rejects(async () => ipcMain.handlers.get(Channels.DownloadsSave)!(
            STRANGERS['a remote page'](), 'https://bucket.example/secret?X-Amz-Signature=abc', 'x.txt'));
        assert.equal(refusals.length, 1);
        assert.match(refusals[0], /downloads:save/);
        assert.match(refusals[0], /attacker\.example/);
        assert.doesNotMatch(refusals[0], /X-Amz-Signature/);
    });
});

describe('guardIpcMain on its own', () => {
    // No handler is synchronous today; a refused sendSync must still be answered, or the page hangs.
    it('answers a refused synchronous send with nothing, and lets the page\'s through', () => {
        const ipcMain = new FakeIpcMain();
        const guarded = guardIpcMain(ipcMain, rendererCaller(INDEX, 'linux'), () => undefined);
        guarded.on('sync', (event: FakeEvent) => { event.returnValue = 'answer'; });
        const stranger = STRANGERS['no frame']();
        stranger.returnValue = 'unset';
        ipcMain.listeners.get('sync')!(stranger);
        assert.equal(stranger.returnValue, undefined);
        const page = fromPage();
        ipcMain.listeners.get('sync')!(page);
        assert.equal(page.returnValue, 'answer');
    });
});

describe('rendererCaller', () => {
    const check = rendererCaller(INDEX, 'linux');

    it('accepts the main frame on the bundle\'s index.html, whatever its route', () => {
        assert.equal(check(fromPage()), true);
        const bare = { url: INDEX_URL };
        assert.equal(check({ sender: { mainFrame: bare }, senderFrame: bare }), true);
    });

    it('refuses every stranger', () => {
        for (const [who, event] of Object.entries(STRANGERS)) {
            assert.equal(check(event()), false, who);
        }
    });

    // Electron's senderFrame is a getter that can throw once the frame is gone.
    it('refuses a frame that cannot be read', () => {
        const event = { sender: { mainFrame }, get senderFrame(): never { throw new Error('gone'); } };
        assert.equal(check(event as any), false);
    });
});
