import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'events';
import { Channels } from '../../shared/ipc-channels';

class FakeWebContents {
    sent: Array<{ channel: string; payload: unknown }> = [];
    send(channel: string, payload: unknown) { this.sent.push({ channel, payload }); }
}

class FakeBrowserWindow {
    static all: FakeBrowserWindow[] = [];
    static getAllWindows() { return FakeBrowserWindow.all; }
    webContents = new FakeWebContents();
}

class FakeIpcMain {
    handlers = new Map<string, (...args: any[]) => any>();
    handle(channel: string, fn: (...args: any[]) => any) { this.handlers.set(channel, fn); }
    async invoke(channel: string, ...args: any[]) { return this.handlers.get(channel)!({}, ...args); }
}

class FakeKv extends EventEmitter {
    store = new Map<string, unknown>();
    async get(k: string) { return this.store.get(k); }
    async set(k: string, v: unknown) { this.store.set(k, v); this.emit('changed', { key: k, value: v }); }
    async remove(k: string) { this.store.delete(k); this.emit('changed', { key: k, value: undefined }); }
    async getAllWithPrefix(p: string) {
        const out: Record<string, unknown> = {};
        for (const [k, v] of this.store) if (k.startsWith(p)) out[k] = v;
        return out;
    }
}

// Dynamic import so the module under test sees our fakes
async function loadModule() {
    const ipcMain = new FakeIpcMain();
    FakeBrowserWindow.all = [new FakeBrowserWindow()];
    const mod = await import('./storage');
    return { ipcMain, mod, win: FakeBrowserWindow.all[0] };
}

describe('registerStorageHandlers', () => {
    let kv: FakeKv;

    beforeEach(() => { kv = new FakeKv(); });

    it('dispatches storage:get to kv.get', async () => {
        const { ipcMain, mod } = await loadModule();
        mod.registerStorageHandlers(kv as any, ipcMain as any, FakeBrowserWindow as any);
        await kv.set('foo', 42);
        assert.strictEqual(await ipcMain.invoke(Channels.StorageGet, 'foo'), 42);
    });

    it('holds every request, and reports no change, until the store is ready', async () => {
        const { ipcMain, mod, win } = await loadModule();
        let ready!: () => void;
        mod.registerStorageHandlers(kv as any, ipcMain as any, FakeBrowserWindow as any, new Promise<void>(resolve => { ready = resolve; }));
        await kv.set('flag', 'stale');

        const answers: string[] = [];
        const requests = [
            ipcMain.invoke(Channels.StorageGet, 'flag').then(v => answers.push(`get ${v}`)),
            ipcMain.invoke(Channels.StorageGetAll, 'fl').then(v => answers.push(`getAll ${v.flag}`)),
            ipcMain.invoke(Channels.StorageSet, 'late', 1).then(() => answers.push('set')),
            ipcMain.invoke(Channels.StorageRemove, 'gone').then(() => answers.push('remove')),
        ];
        await new Promise(resolve => setImmediate(resolve));
        assert.deepEqual(answers, []);
        assert.equal(kv.store.has('late'), false);

        await kv.set('flag', 'corrected');
        assert.deepEqual(win.webContents.sent, []);
        ready();
        await Promise.all(requests);
        assert.deepEqual([...answers].sort(), ['get corrected', 'getAll corrected', 'remove', 'set']);
        assert.deepEqual(win.webContents.sent.map(s => (s.payload as { key: string }).key).sort(), ['gone', 'late']);
    });

    it('dispatches storage:set to kv.set', async () => {
        const { ipcMain, mod } = await loadModule();
        mod.registerStorageHandlers(kv as any, ipcMain as any, FakeBrowserWindow as any);
        await ipcMain.invoke(Channels.StorageSet, 'foo', { v: 1 });
        assert.deepStrictEqual(await kv.get('foo'), { v: 1 });
    });

    it('dispatches storage:remove to kv.remove', async () => {
        const { ipcMain, mod } = await loadModule();
        mod.registerStorageHandlers(kv as any, ipcMain as any, FakeBrowserWindow as any);
        await kv.set('foo', 1);
        await ipcMain.invoke(Channels.StorageRemove, 'foo');
        assert.strictEqual(await kv.get('foo'), undefined);
    });

    it('dispatches storage:getAll to kv.getAllWithPrefix', async () => {
        const { ipcMain, mod } = await loadModule();
        mod.registerStorageHandlers(kv as any, ipcMain as any, FakeBrowserWindow as any);
        await kv.set('S3C_a', 1);
        await kv.set('S3C_b', 2);
        await kv.set('other', 3);
        const all = await ipcMain.invoke(Channels.StorageGetAll, 'S3C_');
        assert.deepStrictEqual(Object.keys(all).sort(), ['S3C_a', 'S3C_b']);
    });

    it('broadcasts storage:changed to all windows on kv change', async () => {
        const { ipcMain, mod, win } = await loadModule();
        mod.registerStorageHandlers(kv as any, ipcMain as any, FakeBrowserWindow as any);
        await kv.set('observe', 99);
        assert.deepStrictEqual(win.webContents.sent, [
            { channel: Channels.StorageChanged, payload: { key: 'observe', value: 99 } }
        ]);
    });
});
