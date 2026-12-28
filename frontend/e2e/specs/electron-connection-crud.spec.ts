import { test, expect, launchApp, resetUserData } from '../fixtures/electron-app';
import { rowByName } from '../helpers/selectors';
import {
    clickSave,
    fillConnectionForm,
    openNewConnectionDialog,
    validMinistackValues,
} from '../helpers/connection-dialog';

// Start from an empty store so a prior run's connections can't satisfy the
// persistence assertion. USER_DATA_DIR is a temp path we choose, so this needs
// no probe launch — and it can never point at the developer's real app data.
test.beforeAll(() => {
    resetUserData();
});

test.afterAll(() => {
    resetUserData();
});

test.describe('Electron renderer ↔ main IPC chain', () => {
    test('window.electronAPI is exposed by the preload', async ({ electronApp, appPage }) => {
        const apiShape = await appPage.evaluate(() => ({
            hasStorage: typeof (window as { electronAPI?: { storage?: unknown } }).electronAPI?.storage === 'object',
            hasRuntime: typeof (window as { electronAPI?: { runtime?: unknown } }).electronAPI?.runtime === 'object',
            hasUpdater: typeof (window as { electronAPI?: { updater?: unknown } }).electronAPI?.updater === 'object',
            version: (window as { electronAPI?: { runtime?: { version?: unknown } } }).electronAPI?.runtime?.version,
            storageEncrypted: (window as { electronAPI?: { runtime?: { storageEncrypted?: unknown } } })
                .electronAPI?.runtime?.storageEncrypted,
        }));
        expect(apiShape.hasStorage).toBe(true);
        expect(apiShape.hasRuntime).toBe(true);
        expect(apiShape.hasUpdater).toBe(true);
        // What the preload reads as the page loads, before the frame has a URL: the version shown in
        // the app, and whether the store is encrypted, without which the plaintext-storage warning never shows.
        expect(apiShape.version).toBe(await electronApp.evaluate(({ app }) => app.getVersion()));
        expect(typeof apiShape.storageEncrypted).toBe('boolean');
    });

    test('connection round-trips across an app restart', async ({ electronApp, appPage }) => {
        // Save without running Test: this spec is about the store, not S3 (Test
        // against MiniStack is electron-s3.spec.ts's).
        // s3-local-connection.onSubmit() only requires settingsForm.valid; the
        // 'other' provider with the MiniStack-shaped values produces a valid
        // form (name + access/secret key + endpoint + region). The Save path
        // hits DynamicS3ConnectionService → DesktopKeyValueStorage → IPC →
        // SafeKv → encrypted storage.json under app.getPath('userData').
        const name = 'electron-persist-test';
        await openNewConnectionDialog(appPage, 'other');
        await fillConnectionForm(appPage, validMinistackValues({ name }));
        await clickSave(appPage);
        await expect(appPage.locator(rowByName(name))).toBeVisible();

        // Restart: the encrypted JSON on disk must survive, and the renderer
        // must read it back through the same IPC chain on cold boot.
        await electronApp.close();
        const app2 = await launchApp();
        try {
            const page2 = await app2.firstWindow();
            await page2.waitForLoadState('domcontentloaded');
            await expect(page2.locator(rowByName(name))).toBeVisible();
        } finally {
            await app2.close();
        }
    });
});
