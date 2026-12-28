import { test, expect, resetExtensionState } from '../fixtures/extension';
import { getServiceWorker, openExtensionPage } from '../helpers/service-worker';
import {
    setStoredUpdate,
    seedStorageBeforeBoot,
    installReloadMock,
    getReloadCallCount,
    getReopenFlag,
    setReopenFlag,
    getToastFlag,
    seedToastFlagBeforeBoot,
} from '../helpers/extension-update';
import { sel } from '../helpers/selectors';

const VERSION = '9.9.9';

test.describe('Extension Update Nudge (extension mode)', () => {
    test.beforeEach(async ({ context }) => {
        // Full reset wipes extensionUpdate and any other stray keys so
        // banner-absence tests are meaningful.
        await resetExtensionState(context);
    });

    test('Banner appears for an update stored before boot', async ({ context, extensionId }) => {
        await seedStorageBeforeBoot(context, { version: VERSION });

        const page = await openExtensionPage(context, extensionId);

        await expect(page.locator(sel.extUpdateBanner)).toBeVisible();
        await expect(page.locator(sel.extUpdateVersion)).toContainText(VERSION);

        // Each tab is a full Angular bootstrap, and the toolbar icon opens one per click.
        // The analytics event is deduped across tabs; the nudge itself must not be.
        const second = await openExtensionPage(context, extensionId);
        await expect.soft(second.locator(sel.extUpdateBanner)).toBeVisible();
        await expect.soft(second.locator(sel.extUpdateVersion)).toContainText(VERSION);
    });

    test('Banner appears when storage is written after boot', async ({ extensionPage }) => {
        await expect(extensionPage.locator(sel.extUpdateBanner)).toHaveCount(0);

        await setStoredUpdate(extensionPage, { version: VERSION });

        await expect(extensionPage.locator(sel.extUpdateBanner)).toBeVisible();
        await expect(extensionPage.locator(sel.extUpdateVersion)).toContainText(VERSION);
    });

    test('"Update now" calls chrome.runtime.reload and writes a fresh reopen flag', async ({ context, extensionId }) => {
        await seedStorageBeforeBoot(context, { version: VERSION });

        const page = await context.newPage();
        await installReloadMock(page);
        await page.goto(`chrome-extension://${extensionId}/index.html`);

        await expect(page.locator(sel.extUpdateBanner)).toBeVisible();
        // Capture after Angular's router has settled (hash fragment may have been added).
        const expectedUrl = page.url();
        await page.locator(sel.extUpdateApply).click();

        await expect.poll(() => getReloadCallCount(page)).toBe(1);

        // Reopen flag is written with the current URL, fresh timestamp.
        await expect.poll(() => getReopenFlag(page).then(f => f?.url)).toBe(expectedUrl);
        const flag = await getReopenFlag(page);
        expect(flag).not.toBeNull();
        expect(Date.now() - (flag!.requestedAt)).toBeLessThan(10_000);
    });

    test('SW reopens the saved URL and writes the toast flag when the reopen flag is fresh', async ({ context, extensionId }) => {
        // Use a throwaway page to seed storage on the extension origin, and take the URL
        // it settles on as the one to reopen: a route the app does not serve would be
        // rewritten as the reopened tab boots, and the assertion would race that.
        const seedPage = await openExtensionPage(context, extensionId);
        await expect(seedPage.locator('.layout-wrapper')).toBeVisible();
        const targetUrl = seedPage.url();
        await setReopenFlag(seedPage, { url: targetUrl, requestedAt: Date.now() });
        await seedPage.close().catch(() => {});

        const sw = await getServiceWorker(context);
        // A cold worker takes its time over three storage round-trips and the tab, and the
        // 5s default is what this test used to run out of on a loaded runner.
        const opening = context.waitForEvent('page', { timeout: 30_000 });
        // Both flags are read inside the worker call. The reopened tab clears the toast
        // flag as its app boots, so reading it from outside is a race against that boot.
        const flags = await sw.evaluate(async () => {
            await (globalThis as any).reopenAfterUpdateIfPending();
            return chrome.storage.local.get(['reopenAfterUpdate', 'updateAppliedToast']);
        });

        // The tab is identified by being the one that opened. Its URL is still about:blank
        // until the navigation commits, so it cannot be found by matching one.
        const newPage = await opening;
        await expect.poll(() => newPage.url(), { timeout: 15_000 }).toBe(targetUrl);

        expect(flags['reopenAfterUpdate']).toBeUndefined();

        const toast = flags['updateAppliedToast'];
        expect(toast).toBeTruthy();
        expect(toast.version).toMatch(/^\d+\.\d+\.\d+$/);
        expect(Date.now() - toast.writtenAt).toBeLessThan(10_000);

        // Clean up the opened tab so later tests start clean.
        await newPage.close().catch(() => {});
    });

    test('Booting with a fresh updateAppliedToast flag shows the toast and clears the flag', async ({ context, extensionId }) => {
        const TOAST_VERSION = '9.9.9';
        await seedToastFlagBeforeBoot(context, { version: TOAST_VERSION });

        const page = await openExtensionPage(context, extensionId);

        // Toast renders.
        await expect(page.locator(sel.extUpdateToastText))
            .toContainText(`Stream Vessel updated to v${TOAST_VERSION}`);

        // Toast flag was consumed.
        await expect.poll(() => getToastFlag(page)).toBeNull();
    });
});
