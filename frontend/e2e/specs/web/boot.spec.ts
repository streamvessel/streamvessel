import { test, expect } from '../../fixtures/web';

test.describe('web boot', () => {
    // The title rides along on the redirect rather than costing its own launch: reaching
    // /login already requires a guard, a router and a live Angular.
    test('boots as a logged-out visitor and redirects from / to /login', async ({ page, mockBackend }) => {
        mockBackend.loggedIn = false;

        await page.goto('/');

        await expect(page).toHaveURL(/\/login$/);
        await expect.soft(page).toHaveTitle(/Stream\s*Vessel/i);
        await expect.soft(page.locator('app-root')).toBeVisible();
    });

    test('shows it is loading until the app can start', async ({ page, mockBackend: _ }) => {
        // The app's start waits for this answer, as the desktop app's waits for its store.
        let answer!: () => void;
        const held = new Promise<void>(resolve => { answer = resolve; });
        await page.route(/\/be\/api\/install\/config(\?|$)/, async route => {
            await held;
            await route.fallback();
        });
        await page.goto('/s3-connections', { waitUntil: 'commit' });

        const loading = page.getByRole('status', { name: 'Loading Stream Vessel' });
        await expect(loading).toHaveCSS('opacity', '0.5');

        answer();
        await expect(page.locator('.layout-menu')).toBeVisible();
        await expect(loading).toHaveCount(0);
    });
});
