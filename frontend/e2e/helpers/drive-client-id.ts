import type { Page } from '@playwright/test';

/**
 * Puts a made-up Google Drive client id into the app's code as the page loads it, where the build
 * has none: without an id the app hides its Drive actions. Call it before the first `goto`.
 */
export async function withDriveClientId(page: Page): Promise<void> {
    await page.route(url => url.pathname.endsWith('.js'), async route => {
        const response = await route.fetch();
        const source = await response.text();
        await route.fulfill({
            response,
            body: source.replace(/driveClientId:\s*(["'`])\1/, 'driveClientId:"e2e-placeholder.apps.googleusercontent.com"'),
        });
    });
}
