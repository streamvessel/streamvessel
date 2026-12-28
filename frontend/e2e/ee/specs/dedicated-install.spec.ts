import { expect, test } from '../../fixtures/web';
import { ALL_ON } from '../../helpers/install-config';

const menu = (page: import('@playwright/test').Page) => page.locator('.layout-menu');

// A storage provider's dedicated install: its branding, no Stream Vessel sign-in, and
// the console sign-in page in place of the login page, which the sign-in guards reach once.
const DEDICATED = {
    dedicated: true,
    branding: {
        name: 'Acme Cloud', logoUrl: 'https://acme.example/logo.svg',
        colors: { primary: '#1a73e8', accent: '#ff6600' }, consoleUrl: 'https://console.acme.example/',
    },
    signIn: {
        mode: 'console-session', google: false, github: false, email: false,
        consoleWatcher: 'https://console.acme.example/stream-vessel/watcher.html',
    },
    features: { ...ALL_ON.features, sharing: false, publicLinks: false },
};

const CONSOLE_FINGERPRINT = 'f'.repeat(64);

/**
 * Serves the console watcher, which lives on the console's host: it says the console's
 * session is the one this Stream Vessel session was signed in from.
 */
async function serveWatcher(
    page: import('@playwright/test').Page, mockBackend: { consoleFingerprint: string | null },
): Promise<void> {
    mockBackend.consoleFingerprint = CONSOLE_FINGERPRINT;
    await page.route(DEDICATED.signIn.consoleWatcher, route => route.fulfill({
        contentType: 'text/html',
        // The same value as CONSOLE_FINGERPRINT, written in the page rather than spliced into it.
        body: `<script>
            const tell = () => parent.postMessage({ consoleFingerprint: 'f'.repeat(64) }, '*');
            addEventListener('message', tell);
            tell();
        </script>`,
    }));
}

/** Serves the provider's logo, which lives on a host the test cannot reach. */
async function serveLogo(page: import('@playwright/test').Page): Promise<void> {
    await page.route('https://acme.example/logo.svg', route => route.fulfill({
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="40"><rect width="160" height="40" fill="#1a73e8"/></svg>',
    }));
}

test('a dedicated install signed out starts the console sign-in once, and shows a refusal with its branding', async ({ page, mockBackend }) => {
    mockBackend.loggedIn = false;
    mockBackend.installConfig = DEDICATED;
    await serveLogo(page);
    // the server's start would go on to the console's pickup page; here it refuses at once,
    // as a pickup the server turned down does.
    let starts = 0;
    await page.route('**/be/auth/console/start', route => {
        starts++;
        return route.fulfill({
            status: 302,
            headers: { location: '/login?error=sign_in_failed&signInError=NotAConsoleUser' },
        });
    });
    const navigations: string[] = [];
    page.on('framenavigated', frame => {
        if (frame === page.mainFrame()) navigations.push(frame.url());
    });
    await page.goto('/s3-connections');

    await expect(page.getByTestId('console-sign-in-title')).toHaveText('Sign in didn\'t complete');
    await expect(page.getByTestId('console-sign-in-refusal'))
        .toHaveText('This account can\'t use Stream Vessel. Sign in to the console as a user.');
    // The reason is read once, then dropped from the address.
    await expect(page).toHaveURL(/\/login$/);
    expect(starts).toBe(1);
    await expect.soft(page.getByTestId('login-brand-logo')).toHaveAttribute('alt', 'Acme Cloud');
    await expect.soft(page.getByTestId('login-brand-name')).toHaveCount(0);
    await expect.soft(page.getByTestId('topbar-menu-toggle')).toBeHidden();
    await expect.soft(page.getByTestId('console-sign-in-back')).toHaveAttribute('href', 'https://console.acme.example/');
    await expect.soft(page.getByTestId('login-google')).toHaveCount(0);
    await expect.soft(page.getByTestId('login-github')).toHaveCount(0);
    await expect.soft(page.locator('#email-login-address')).toHaveCount(0);
    await expect.soft(page).toHaveTitle('Acme Cloud');

    // No loop: the page stays put. Not pollable, since a loop and a settled page look alike at any one moment.
    const settled = navigations.length;
    // eslint-disable-next-line playwright/no-wait-for-timeout -- bounded wait to prove absence
    await page.waitForTimeout(1_000);
    expect(navigations).toHaveLength(settled);
    expect(starts).toBe(1);
    await expect(page).toHaveURL(/\/login$/);
});

test('a dedicated install signed in shows its logo, its colour and the way back to its console', async ({ page, mockBackend }) => {
    mockBackend.installConfig = DEDICATED;
    await serveLogo(page);
    await serveWatcher(page, mockBackend);
    await page.goto('/s3-connections');

    await expect(page.getByTestId('topbar-back-to-console')).toHaveAttribute('href', 'https://console.acme.example/');
    await expect.soft(page.getByTestId('topbar-brand-logo')).toHaveAttribute('src', 'https://acme.example/logo.svg');
    await expect.soft(page.getByTestId('topbar-menu-toggle')).toBeVisible();
    await expect.soft(menu(page).getByRole('link', { name: 'Shared access' })).toHaveCount(0);
    // The real palette, not a stub: #1a73e8's 600 step (#1662c5) under white text.
    await expect.soft(page.getByTestId('add-connection-button'))
        .toHaveCSS('background-color', 'rgb(22, 98, 197)');
});

test('a dedicated install shows its name where its logo does not load', async ({ page, mockBackend }) => {
    mockBackend.installConfig = DEDICATED;
    await page.route('https://acme.example/logo.svg', route => route.fulfill({ status: 404 }));
    await serveWatcher(page, mockBackend);
    await page.goto('/s3-connections');

    await expect(page.getByTestId('topbar-brand-name')).toHaveText('Acme Cloud');
    await expect.soft(page.getByTestId('topbar-brand-logo')).toHaveCount(0);
});
