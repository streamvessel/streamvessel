import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'events';
import { Channels } from '../../shared/ipc-channels';

class FakeAutoUpdater extends EventEmitter {
    // What electron-updater sets for a running pre-release version.
    allowPrerelease = true;
    autoDownload = true;
    disableDifferentialDownload = false;
    currentVersion = { version: '0.1.0' };
    allowPrereleaseAtFirstCheck: boolean | null = null;
    quitAndInstallCalls: Array<[boolean | undefined, boolean | undefined]> = [];
    checkForUpdatesAndNotifyCount = 0;
    checkForUpdatesCount = 0;
    checkResult: unknown = null;
    quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean) { this.quitAndInstallCalls.push([isSilent, isForceRunAfter]); }
    async checkForUpdatesAndNotify() {
        this.allowPrereleaseAtFirstCheck ??= this.allowPrerelease;
        this.checkForUpdatesAndNotifyCount++;
    }
    async checkForUpdates() {
        this.checkForUpdatesCount++;
        if (this.checkResult instanceof Error) throw this.checkResult;
        return this.checkResult;
    }
}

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

describe('registerUpdaterHandlers', () => {
    let updater: FakeAutoUpdater;
    let ipcMain: FakeIpcMain;
    let win: FakeBrowserWindow;
    let mod: typeof import('./updater');

    beforeEach(async () => {
        updater = new FakeAutoUpdater();
        ipcMain = new FakeIpcMain();
        win = new FakeBrowserWindow();
        FakeBrowserWindow.all = [win];
        mod = await import('./updater');
    });

    for (const [platform, disabled] of [['win32', true], ['linux', false]] as const) {
        it(`${disabled ? 'downloads whole updates' : 'downloads only what changed'} on ${platform}`, () => {
            mod.registerUpdaterHandlers(updater as any, ipcMain as any, FakeBrowserWindow as any, undefined, platform);
            assert.equal(updater.disableDifferentialDownload, disabled);
        });
    }

    it('follows stable releases even from a pre-release build, before the first check', () => {
        mod.registerUpdaterHandlers(updater as any, ipcMain as any, FakeBrowserWindow as any, undefined, 'win32');
        assert.equal(updater.allowPrereleaseAtFirstCheck, false);
    });

    it('broadcasts checking on checking-for-update', () => {
        mod.registerUpdaterHandlers(updater as any, ipcMain as any, FakeBrowserWindow as any, undefined, 'win32');
        updater.emit('checking-for-update');
        assert.deepStrictEqual(win.webContents.sent, [
            { channel: Channels.UpdaterStatus, payload: { state: 'checking' } }
        ]);
    });

    it('broadcasts available with version on update-available', () => {
        mod.registerUpdaterHandlers(updater as any, ipcMain as any, FakeBrowserWindow as any, undefined, 'win32');
        updater.emit('update-available', { version: '0.2.0' });
        assert.deepStrictEqual(win.webContents.sent.at(-1), {
            channel: Channels.UpdaterStatus, payload: { state: 'available', version: '0.2.0' }
        });
    });

    it('broadcasts downloaded with version on update-downloaded', () => {
        mod.registerUpdaterHandlers(updater as any, ipcMain as any, FakeBrowserWindow as any, undefined, 'win32');
        updater.emit('update-downloaded', { version: '0.2.0' });
        assert.deepStrictEqual(win.webContents.sent.at(-1), {
            channel: Channels.UpdaterStatus, payload: { state: 'downloaded', version: '0.2.0' }
        });
    });

    it('broadcasts a failed check as a check error', () => {
        mod.registerUpdaterHandlers(updater as any, ipcMain as any, FakeBrowserWindow as any, undefined, 'win32');
        updater.emit('error', new Error('network down'), 'Cannot check for updates: Error: network down');
        assert.deepStrictEqual(win.webContents.sent.at(-1), {
            channel: Channels.UpdaterStatus, payload: { state: 'error', message: 'network down', during: 'check' }
        });
    });

    // The renderer shows only download errors, so a check that fails mid-download must not pass
    // for one, nor hide the download's own failure after it.
    it('labels an error by where electron-updater raised it, whatever else is running', () => {
        mod.registerUpdaterHandlers(updater as any, ipcMain as any, FakeBrowserWindow as any, undefined, 'win32');
        updater.emit('update-available', { version: '0.2.0' });
        updater.emit('error', new Error('network down'), 'Cannot check for updates: Error: network down');
        assert.deepStrictEqual(win.webContents.sent.at(-1)?.payload, { state: 'error', message: 'network down', during: 'check' });

        updater.emit('error', new Error('sha512 checksum mismatch'), 'Error: sha512 checksum mismatch\n    at …');
        assert.deepStrictEqual(win.webContents.sent.at(-1)?.payload, { state: 'error', message: 'sha512 checksum mismatch', during: 'download' });
    });

    it('keeps the first line of an HTTP error, whose message carries the response headers', () => {
        mod.registerUpdaterHandlers(updater as any, ipcMain as any, FakeBrowserWindow as any, undefined, 'win32');
        updater.emit('error', new Error('HttpError: 404 \n"method: GET url: https://x/latest.yml"\nHeaders: {...}'), 'Cannot check for updates: …');
        assert.deepStrictEqual(win.webContents.sent.at(-1)?.payload, { state: 'error', message: 'HttpError: 404', during: 'check' });
        assert.equal(mod.briefMessage('x'.repeat(500)).length, 200);
    });

    it('answers updater:check with what the check found', async () => {
        mod.registerUpdaterHandlers(updater as any, ipcMain as any, FakeBrowserWindow as any, undefined, 'win32');
        // The installed version, not the feed's: here a staged 0.2.0 this machine is not offered.
        updater.checkResult = { isUpdateAvailable: false, updateInfo: { version: '0.2.0' } };
        assert.deepStrictEqual(await ipcMain.invoke(Channels.UpdaterCheck), { state: 'current', version: '0.1.0' });
        updater.checkResult = { isUpdateAvailable: true, updateInfo: { version: '0.2.0' } };
        assert.deepStrictEqual(await ipcMain.invoke(Channels.UpdaterCheck), { state: 'available', version: '0.2.0' });
        updater.checkResult = null;
        assert.deepStrictEqual(await ipcMain.invoke(Channels.UpdaterCheck), { state: 'unsupported' });
        updater.checkResult = new Error('ENOTFOUND github.com\nmore');
        assert.deepStrictEqual(await ipcMain.invoke(Channels.UpdaterCheck), { state: 'error', message: 'ENOTFOUND github.com' });
    });

    it('installs silently and restarts the app on updater:apply', async () => {
        mod.registerUpdaterHandlers(updater as any, ipcMain as any, FakeBrowserWindow as any, undefined, 'win32');
        await ipcMain.invoke(Channels.UpdaterApply);
        assert.deepStrictEqual(updater.quitAndInstallCalls, [[true, true]]);
    });

    // Squirrel.Mac would refuse the update, so a Mac is offered the download instead.
    it('on a Mac downloads nothing, marks what it finds manual, and opens the download page to apply', async () => {
        let opened = 0;
        mod.registerUpdaterHandlers(updater as any, ipcMain as any, FakeBrowserWindow as any, undefined, 'darwin', () => { opened++; });
        assert.equal(updater.autoDownload, false);

        updater.emit('update-available', { version: '0.2.0' });
        assert.deepStrictEqual(win.webContents.sent.at(-1)?.payload, { state: 'available', version: '0.2.0', manual: true });
        updater.checkResult = { isUpdateAvailable: true, updateInfo: { version: '0.2.0' } };
        assert.deepStrictEqual(await ipcMain.invoke(Channels.UpdaterCheck), { state: 'available', version: '0.2.0', manual: true });

        await ipcMain.invoke(Channels.UpdaterApply);
        assert.equal(opened, 1);
        assert.deepStrictEqual(updater.quitAndInstallCalls, []);
    });

    it('triggers an immediate check at registration', () => {
        mod.registerUpdaterHandlers(updater as any, ipcMain as any, FakeBrowserWindow as any, undefined, 'win32');
        assert.strictEqual(updater.checkForUpdatesAndNotifyCount, 1);
    });

    it('reports no latched status before anything has happened', async () => {
        mod.registerUpdaterHandlers(updater as any, ipcMain as any, FakeBrowserWindow as any, undefined, 'win32');
        assert.strictEqual(await ipcMain.invoke(Channels.UpdaterGetStatus), null);
    });

    // The renderer subscribes long after registration, so an event fired with
    // no window listening must still be retrievable — otherwise a downloaded
    // update stays invisible until the next 6h check.
    it('latches the last status for a renderer that subscribes late', async () => {
        mod.registerUpdaterHandlers(updater as any, ipcMain as any, FakeBrowserWindow as any, undefined, 'win32');
        FakeBrowserWindow.all = [];  // nothing listening yet
        updater.emit('update-downloaded', { version: '0.2.0' });

        assert.deepStrictEqual(
            await ipcMain.invoke(Channels.UpdaterGetStatus),
            { state: 'downloaded', version: '0.2.0' },
        );
    });

    it('keeps only the most recent status', async () => {
        mod.registerUpdaterHandlers(updater as any, ipcMain as any, FakeBrowserWindow as any, undefined, 'win32');
        updater.emit('checking-for-update');
        updater.emit('update-downloaded', { version: '0.2.0' });

        assert.deepStrictEqual(
            await ipcMain.invoke(Channels.UpdaterGetStatus),
            { state: 'downloaded', version: '0.2.0' },
        );
    });
});
