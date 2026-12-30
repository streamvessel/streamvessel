import { expect, type Page } from '@playwright/test';
import { sel } from './selectors';

/** Signing in to an account in the desktop app, against whatever server the spec stands in. */

export const EMAIL = 'user@example.com';
export const TOKEN = 'svcs_e2e';

/** What the server answers a sign-in with. */
export const tokenAnswer = () => ({
    token: TOKEN,
    expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
    user: { email: EMAIL },
});

export async function openSignIn(page: Page): Promise<void> {
    await expect(page.locator(sel.addConnectionButton), 'the app booted').toBeVisible({ timeout: 20_000 });
    await page.evaluate(() => { location.hash = '#/login'; });
    await expect(page.getByTestId('server-address-current')).toHaveText('app.streamvessel.com');
}

/** Picks another server on the sign-in page. */
export async function useServer(page: Page, origin: string): Promise<void> {
    await page.getByTestId('server-address-change').click();
    await page.locator('#server-address').fill(origin);
    await page.getByTestId('server-address-save').click();
}

export async function signInByEmail(page: Page): Promise<void> {
    await page.locator('#email-login-address').fill(EMAIL);
    await page.getByTestId('email-login-submit').click();
    await page.getByTestId('email-login-code').locator('input').first().click();
    await page.keyboard.type('123456');
    await page.getByTestId('email-login-verify').click();
}

export async function expectSignedIn(page: Page): Promise<void> {
    await page.waitForURL(/#\/s3-connections(?:$|\?)/);
    await page.getByTestId('topbar-account-toggle').click();
    await expect(page.getByTestId('topbar-email')).toHaveText(EMAIL);
}
