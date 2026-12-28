import { test, expect, type BrowserContext } from '@playwright/test';
import path from 'node:path';
import { launchExtensionContext } from '../fixtures/extension';
import { blockGa4 } from '../helpers/ga4-route';
import { getServiceWorker, getExtensionId } from '../helpers/service-worker';
import { makeBaselineStorage } from '../fixtures/constants';

// Loads the copy that kept optional_host_permissions optional, so the runtime
// gate actually fires — the rest of the suite folds them in at install time.
const UNGRANTED_EXT = path.resolve(__dirname, '../../dist/extension-e2e-ungranted');

// The point of this spec is the COLD LOAD straight to #/login. HostAccessPromptComponent
// is declared only in the lazy SvModule, and /login is not an SvModule route, so if the
// dialog needed that module to have been instantiated it would silently fail to open
// here while working perfectly on the normal path (the extension opens at #/, which is
// an SvModule route). No other spec exercises that ordering.
test('backend login surfaces the host-permission priming dialog on a cold load to /login', async () => {
    const ctx: BrowserContext = await launchExtensionContext(UNGRANTED_EXT);
    try {
        await blockGa4(ctx);

        const sw = await getServiceWorker(ctx);
        const extId = await getExtensionId(ctx);

        const grantedAtInstall = await sw.evaluate(() => new Promise<boolean>(resolve =>
            (globalThis as any).chrome.permissions.contains({ origins: ['https://app.streamvessel.com/*'] }, resolve)));
        expect(grantedAtInstall).toBe(false);

        await sw.evaluate((baseline) => new Promise<void>(resolve =>
            (globalThis as any).chrome.storage.local.clear(() =>
                (globalThis as any).chrome.storage.local.set(baseline, () => resolve()))), makeBaselineStorage());

        const page = await ctx.newPage();
        await page.goto(`chrome-extension://${extId}/index.html#/login?features=-DISABLE_LOGIN`);

        // Precondition: the flag override took effect, so loginEnabledGuard let /login render.
        await expect(page.getByTestId('login-google')).toHaveCount(1);

        await page.locator('#email-login-address').fill('user@example.com');
        await page.getByTestId('email-login-submit').click();

        // The gate fired and the dialog rendered without SvModule ever loading.
        await expect(page.locator('[data-testid="host-access-allow"]')).toBeVisible();
        // The request never left: the user is still on the address step.
        await expect(page.getByTestId('email-login-sent-notice')).toHaveCount(0);
    } finally {
        await ctx.close();
    }
});
