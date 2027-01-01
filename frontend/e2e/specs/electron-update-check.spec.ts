import type { ElectronApplication } from '@playwright/test';
import { test, expect, resetUserData } from '../fixtures/electron-app';
import { sel } from '../helpers/selectors';

/**
 * Help › Check for Updates and the failures the user is told about. An unpacked app never
 * checks, so the main process's electron-updater is reached from the test and stubbed: what is
 * under test is everything after it, from the menu item to the toast.
 */

/**
 * Runs `fn` on the main process's electron-updater, the instance updater.ts registered on. Found in
 * the module cache: Playwright's loader is the main module here, and resolves from elsewhere.
 */
function onUpdater(app: ElectronApplication, fn: string): Promise<void> {
    return app.evaluate((_electron, body) => {
        const cache = (process.mainModule!.constructor as unknown as { _cache: Record<string, { exports: unknown }> })._cache;
        const key = Object.keys(cache).find(k => /[\\/]electron-updater[\\/]out[\\/]main\.js$/.test(k));
        if (!key) throw new Error('electron-updater is not loaded');
        const { autoUpdater } = cache[key].exports as { autoUpdater: unknown };
        new Function('autoUpdater', body)(autoUpdater);
    }, fn);
}

function clickCheckForUpdates(app: ElectronApplication): Promise<void> {
    return app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.getMenuItemById('check-for-updates')!.click());
}

test.beforeAll(() => {
    resetUserData();
});

test.afterAll(() => {
    resetUserData();
});

test('Help › Check for Updates says what it found', async ({ electronApp, appPage }) => {
    await expect(appPage.locator(sel.addConnectionButton), 'the app booted').toBeVisible({ timeout: 20_000 });
    const toast = appPage.locator(sel.extUpdateToastText);

    // Unpacked, as here, electron-updater declines to check.
    await clickCheckForUpdates(electronApp);
    await expect(toast.filter({ hasText: 'Only the installed app checks for updates.' })).toBeVisible();

    // The feed's latest is not this machine's: the toast names the version installed.
    const installed = await electronApp.evaluate(({ app }) => app.getVersion());
    await onUpdater(electronApp, `autoUpdater.checkForUpdates = async () => ({ isUpdateAvailable: false, updateInfo: { version: '9.9.9' } });`);
    await clickCheckForUpdates(electronApp);
    await expect(toast.filter({ hasText: `Stream Vessel is up to date (v${installed}).` })).toBeVisible();

    await onUpdater(electronApp, `autoUpdater.checkForUpdates = async () => { throw new Error('HttpError: 404\\nheaders follow'); };`);
    await clickCheckForUpdates(electronApp);
    await expect(toast.filter({ hasText: 'Could not check for updates: HttpError: 404' })).toBeVisible();
    await expect(toast.filter({ hasText: 'headers follow' }), 'only the first line of the error').toHaveCount(0);
});

test('an update that fails to download is reported; a failed check is not', async ({ electronApp, appPage }) => {
    await expect(appPage.locator(sel.addConnectionButton), 'the app booted').toBeVisible({ timeout: 20_000 });
    const toast = appPage.locator(sel.extUpdateToastText);

    // Raised as electron-updater raises each: a check's with its "Cannot check" detail, here while a
    // download is in flight, which must not make it pass for the download's.
    const checkFailed = `const e = new Error('net::ERR_INTERNET_DISCONNECTED'); autoUpdater.emit('error', e, 'Cannot check for updates: ' + e.stack);`;
    await onUpdater(electronApp, `autoUpdater.emit('update-available', { version: '9.9.9' }); ${checkFailed}`);
    await onUpdater(electronApp, `const e = new Error('sha512 checksum mismatch'); autoUpdater.emit('error', e, e.stack);`);

    await expect(toast.filter({ hasText: 'The update could not be downloaded: sha512 checksum mismatch' })).toBeVisible();
    await expect(toast.filter({ hasText: 'ERR_INTERNET_DISCONNECTED' })).toHaveCount(0);
});

// A Mac keeps the app and its menu bar once the last window is closed; here it is only kept from quitting.
test('Check for Updates picked with no window open opens one and answers there', async ({ electronApp, appPage }) => {
    await expect(appPage.locator(sel.addConnectionButton), 'the app booted').toBeVisible({ timeout: 20_000 });
    await electronApp.evaluate(({ app }) => { app.removeAllListeners('window-all-closed'); app.on('window-all-closed', () => undefined); });
    await appPage.close();

    const reopened = electronApp.waitForEvent('window');
    await clickCheckForUpdates(electronApp);
    await expect((await reopened).locator(sel.extUpdateToastText).filter({ hasText: 'Only the installed app checks for updates.' }))
        .toBeVisible({ timeout: 20_000 });
});
