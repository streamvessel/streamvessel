import { test, expect, resetUserData } from '../fixtures/electron-app';
import { sel } from '../helpers/selectors';

/**
 * The renderer warns while credentials are stored unencrypted: main.ts falls back to a
 * plaintext SafeKv when safeStorage is unavailable, and every secret key saved then lands in
 * storage.json in the clear.
 *
 * No switch forces the fallback; the spec asks the main process which store this run got and
 * holds the banner to that. A Linux runner without a keyring has no encryption (Electron 44
 * reports it unavailable there), so CI covers the warning; its absence is covered by a local run
 * on Windows, with DPAPI, and by the banner's unit spec.
 */

test.beforeAll(() => {
    resetUserData();
});

test.afterAll(() => {
    resetUserData();
});

test('the storage warning shows exactly when safeStorage is unavailable', async ({ electronApp, appPage }) => {
    const encrypted = await electronApp.evaluate(({ safeStorage }) => safeStorage.isEncryptionAvailable());
    await expect(appPage.locator(sel.addConnectionButton), 'the app booted').toBeVisible({ timeout: 20_000 });

    const banner = appPage.locator(sel.storageWarningBanner);
    await expect(banner, 'one banner when unencrypted, none otherwise').toHaveCount(Number(!encrypted));
    expect.soft((await banner.allTextContents()).every(text => text.includes('stored unencrypted'))).toBe(true);
    // It takes the shared slot, which is what moves the topbar out from under it.
    expect.soft(await appPage.evaluate(() => document.body.classList.contains('has-engagement-banner')),
        'the layout offset for a banner').toBe(!encrypted);
});
