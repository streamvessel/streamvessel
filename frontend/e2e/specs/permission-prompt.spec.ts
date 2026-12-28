import { test, expect, type BrowserContext } from '@playwright/test';
import path from 'node:path';
import { launchExtensionContext } from '../fixtures/extension';
import { sel } from '../helpers/selectors';
import { addOnThisDevice } from '../helpers/connection-dialog';
import { blockGa4 } from '../helpers/ga4-route';
import { getServiceWorker, getExtensionId } from '../helpers/service-worker';
import { makeBaselineStorage } from '../fixtures/constants';

// The rest of the suite loads the copy whose optional_host_permissions were
// folded in at install time, so the native prompt never blocks. This spec needs
// the opposite: a fresh profile on the copy that kept them optional, so the
// runtime gate fires. Chrome's native prompt can't be clicked from Playwright,
// but the in-app priming dialog that precedes it is page DOM — that is the proof
// the gate fired, and what this asserts.
const UNGRANTED_EXT = path.resolve(__dirname, '../../dist/extension-e2e-ungranted');

test('the Test Connection button surfaces the host-permission priming dialog when access is not yet granted', async () => {
    const ctx: BrowserContext = await launchExtensionContext(UNGRANTED_EXT);
    try {
        // Keep GA4 traffic out of the live property (matches the shared fixture).
        await blockGa4(ctx);

        const sw = await getServiceWorker(ctx);
        const extId = await getExtensionId(ctx);

        // Precondition: the broad optional host access is NOT granted at install.
        const grantedAtInstall = await sw.evaluate(() => new Promise<boolean>(resolve =>
            (globalThis as any).chrome.permissions.contains({ origins: ['https://s3.wasabisys.com/*'] }, resolve)));
        expect(grantedAtInstall).toBe(false);

        // Land on the connections page (skip first-run welcome).
        await sw.evaluate((baseline) => new Promise<void>(resolve =>
            (globalThis as any).chrome.storage.local.clear(() =>
                (globalThis as any).chrome.storage.local.set(baseline, () => resolve()))), makeBaselineStorage());

        const page = await ctx.newPage();
        await page.goto(`chrome-extension://${extId}/index.html`);

        await addOnThisDevice(page, 's3');
        await expect(page.locator(sel.nameInput)).toBeVisible();
        await page.locator(sel.providerTileOther).click();
        await page.locator(sel.nameInput).fill('prompt-test');
        await page.locator(sel.accessKeyInput).fill('AKIA_TEST');
        await page.locator(sel.secretKeyInput).fill('secret_test');
        await page.locator(sel.serviceEndpointInput).fill('https://s3.wasabisys.com');
        await page.locator(sel.testButton).click();

        // Gate fired: the priming dialog is shown and the test did NOT proceed to
        // bucket listing (no S3 call happened without granted host access).
        await expect(page.locator('[data-testid="host-access-allow"]')).toBeVisible();
        await expect(page.locator(sel.bucketList)).toBeHidden();
    } finally {
        await ctx.close();
    }
});
