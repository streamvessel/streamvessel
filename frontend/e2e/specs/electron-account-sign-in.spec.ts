import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Page } from '@playwright/test';
import { test, expect, resetUserData } from '../fixtures/electron-app';
import { sel } from '../helpers/selectors';

/**
 * Signing in to an account in the desktop app: by email against a server the user picked, over real
 * HTTP, and with Google through the system browser, for which the test stands in.
 */

const EMAIL = 'user@example.com';
const TOKEN = 'svcs_e2e';
const tokenAnswer = () => ({
    token: TOKEN,
    expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
    user: { email: EMAIL },
});

/** What each account route answers, whoever serves it; null for one the app may go without. */
function answerFor(method: string, path: string): unknown {
    if (path === '/be/auth/token/otp' || path === '/be/auth/token/exchange') return tokenAnswer();
    if (path === '/be/auth' || path === '/be/api/users/me/registration') return { status: true };
    if (method === 'GET' && path.startsWith('/be/api/s3/')) return [];
    return null;
}

async function openSignIn(page: Page): Promise<void> {
    await expect(page.locator(sel.addConnectionButton), 'the app booted').toBeVisible({ timeout: 20_000 });
    await page.evaluate(() => { location.hash = '#/login'; });
    await expect(page.getByTestId('server-address-current')).toHaveText('app.streamvessel.com');
}

async function expectSignedIn(page: Page): Promise<void> {
    await page.waitForURL(/#\/s3-connections(?:$|\?)/);
    await page.getByTestId('topbar-account-toggle').click();
    await expect(page.getByTestId('topbar-email')).toHaveText(EMAIL);
}

test.beforeEach(() => resetUserData());

test.afterAll(() => resetUserData());

test('an email code signs in to the server the user picked, which sends no CORS headers', async ({ appPage }) => {
    const seen: { line: string; authorization?: string; origin?: string }[] = [];
    const server = http.createServer((request, response) => {
        const path = request.url!.split('?')[0];
        seen.push({
            line: `${request.method} ${path}`,
            authorization: request.headers.authorization,
            origin: request.headers.origin,
        });
        request.resume();
        if (path === '/be/auth/token/otp/request') {
            response.writeHead(202).end();
            return;
        }
        const answer = answerFor(request.method!, path);
        response.writeHead(answer === null ? 404 : 200, { 'Content-Type': 'application/json' }).end(JSON.stringify(answer));
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
        await openSignIn(appPage);
        await appPage.getByTestId('server-address-change').click();
        await appPage.locator('#server-address').fill(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
        await appPage.getByTestId('server-address-save').click();
        // Only the build's own server is known to have them.
        await expect(appPage.getByTestId('login-google')).toHaveCount(0);

        await appPage.locator('#email-login-address').fill(EMAIL);
        await appPage.getByTestId('email-login-submit').click();
        await appPage.getByTestId('email-login-code').locator('input').first().click();
        await appPage.keyboard.type('123456');
        await appPage.getByTestId('email-login-verify').click();
        await expectSignedIn(appPage);

        // The account's connections are asked for with the token, and nothing was preflighted.
        await expect.poll(() => seen.find(r => r.line === 'GET /be/api/s3/connections')?.authorization).toBe(`Bearer ${TOKEN}`);
        expect(seen.filter(r => r.line.startsWith('OPTIONS'))).toEqual([]);

        // The next start is signed in: the token and the server were both kept.
        await appPage.reload();
        await expect.poll(() => seen.find(r => r.line === 'GET /be/auth')?.authorization).toBe(`Bearer ${TOKEN}`);
    } finally {
        server.closeAllConnections();
        server.close();
    }
});

test('Google signs in through the system browser on the default server, and can be cancelled', async ({ electronApp, appPage }) => {
    let exchanged: { code?: string; codeVerifier?: string } = {};
    await electronApp.context().route('https://app.streamvessel.com/**', async route => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        if (path === '/be/auth/token/exchange') exchanged = request.postDataJSON();
        const answer = answerFor(request.method(), path);
        await route.fulfill({ status: answer === null ? 404 : 200, contentType: 'application/json', body: JSON.stringify(answer) });
    });
    // The system browser: it remembers where it was sent, and goes nowhere by itself.
    await electronApp.evaluate(({ shell }) => {
        const opened: string[] = [];
        (globalThis as any).openedInBrowser = opened;
        shell.openExternal = async (url: string) => { opened.push(url); };
    });
    const opened = () => electronApp.evaluate(() => (globalThis as any).openedInBrowser as string[]);

    await openSignIn(appPage);
    await appPage.getByTestId('login-google').click();
    await expect(appPage.getByTestId('login-in-browser')).toBeVisible();
    await appPage.getByTestId('login-cancel').click();
    await expect(appPage.getByTestId('login-in-browser')).toHaveCount(0);
    await expect(appPage.getByTestId('login-provider-error')).toHaveCount(0);

    await appPage.getByTestId('login-google').click();
    await expect.poll(async () => (await opened()).length).toBe(2);
    const authUrl = new URL((await opened())[1]);
    expect(authUrl.origin + authUrl.pathname).toBe('https://app.streamvessel.com/be/oauth2/authorization/google');
    const callback = authUrl.searchParams.get('client_callback')!;
    expect(callback).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);

    // The server's redirect, as the browser would follow it.
    expect((await fetch(`${callback}?code=one-shot`)).status).toBe(200);
    await expectSignedIn(appPage);
    expect(exchanged.code).toBe('one-shot');
    expect(exchanged.codeVerifier).toBeTruthy();
});
