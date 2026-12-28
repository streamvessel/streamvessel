import { expect, test } from '../../fixtures/web';
import { ALL_ON } from '../../helpers/install-config';

/**
 * The server decides which server features the web app shows (GET /be/api/install/config).
 * The mock answers 404 by default, as a server without the route does.
 */

const menu = (page: import('@playwright/test').Page) => page.locator('.layout-menu');

test('a server that serves everything shows what the build offers, as today', async ({ page, mockBackend }) => {
    mockBackend.installConfig = ALL_ON;
    await page.goto('/s3-connections');

    for (const name of ['AI apps', 'Maintenance', 'Shared access', 'Public links']) {
        await expect.soft(menu(page).getByRole('link', { name })).toBeVisible();
    }
});

test('hides what the server switches off: menu entries and their pages', async ({ page, mockBackend }) => {
    mockBackend.installConfig = { ...ALL_ON, features: { ...ALL_ON.features, mcp: false, sharing: false } };
    await page.goto('/s3-connections');

    await expect(menu(page).getByRole('link', { name: 'Maintenance' })).toBeVisible();
    await expect.soft(menu(page).getByRole('link', { name: 'AI apps' })).toHaveCount(0);
    await expect.soft(menu(page).getByRole('link', { name: 'Shared access' })).toHaveCount(0);

    await page.goto('/mcp');
    await expect(page.getByTestId('mcp-token-list')).toHaveCount(0);
    await expect(page).toHaveURL(/notfound/);
});

test('offers the sign-in methods the server names', async ({ page, mockBackend }) => {
    mockBackend.loggedIn = false;
    mockBackend.installConfig = { ...ALL_ON, signIn: { ...ALL_ON.signIn, google: false, github: false } };
    await page.goto('/login');

    await expect(page.locator('#email-login-address')).toBeVisible();
    await expect.soft(page.getByTestId('login-google')).toHaveCount(0);
    await expect.soft(page.getByTestId('login-github')).toHaveCount(0);
});

test("shows Can't reach Stream Vessel with nothing to go by, and opens once the server answers", async ({ page, mockBackend }) => {
    mockBackend.installConfigStatus = 503;
    await page.goto('/s3-connections');

    await expect(page.getByTestId('server-unreachable')).toBeVisible({ timeout: 20_000 });
    await expect(menu(page)).toHaveCount(0);

    mockBackend.installConfig = ALL_ON;
    await page.getByTestId('server-unreachable-retry').click();

    await expect(page.getByTestId('server-unreachable')).toHaveCount(0);
    await expect(menu(page).getByRole('link', { name: 'Shared access' })).toBeVisible();
});

test('a shared install keeps the app\'s own logo and no console link', async ({ page, mockBackend }) => {
    mockBackend.installConfig = ALL_ON;
    await page.goto('/s3-connections');

    await expect(menu(page).getByRole('link', { name: 'Maintenance' })).toBeVisible();
    await expect.soft(page.getByTestId('topbar-back-to-console')).toHaveCount(0);
    await expect.soft(page.getByTestId('topbar-brand-logo')).toHaveCount(0);
});
