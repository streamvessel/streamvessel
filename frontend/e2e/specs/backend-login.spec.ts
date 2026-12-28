import { test, expect } from '../fixtures/extension';
import { makeBaselineStorage } from '../fixtures/constants';
import { resetExtensionStorage } from '../helpers/extension-storage';
import { closeExtraPages, openExtensionPage } from '../helpers/service-worker';
import { sel } from '../helpers/selectors';
import { pickConnectionType } from '../helpers/connection-dialog';

const OTP_REQUEST = '**/be/auth/token/otp/request';
const OTP_VERIFY = '**/be/auth/token/otp';
const AUTH_PROBE = '**/be/auth';
const REGISTRATION = '**/be/api/users/me/registration';
const CONNECTIONS = '**/be/api/s3/connections';
const PROFILE = '**/be/api/users/me';
const MCP_TOKENS = '**/be/api/mcp/tokens';

const EMAIL = 'user@example.com';
const CODE = '123456';
const TOKEN = 'svcs_e2e';
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

const LOGIN_ROUTE = '#/login';
const HOME_ROUTE = '#/';

test.describe('Backend login (extension mode)', () => {

    test.beforeEach(async ({ context }) => {
        await resetExtensionStorage(context, makeBaselineStorage());
        await closeExtraPages(context);
    });

    test.afterEach(async ({ context }) => {
        for (const pattern of [OTP_REQUEST, OTP_VERIFY, AUTH_PROBE, REGISTRATION, CONNECTIONS, PROFILE, MCP_TOKENS]) {
            await context.unroute(pattern);
        }
        // The stored token would otherwise outlive this spec in the worker's profile.
        await resetExtensionStorage(context, {});
    });

    test('backend login signs a packaged client in, stores its token, and unlocks both kinds of connection',
        async ({ context, extensionId }) => {
            let seenAuthorization: string | undefined;
            let registrationHits = 0;

            await context.route(OTP_REQUEST, async route => {
                await route.fulfill({ status: 202, body: '' });
            });
            await context.route(OTP_VERIFY, async route => {
                await route.fulfill({
                    status: 200,
                    contentType: 'application/json',
                    body: JSON.stringify({
                        token: TOKEN,
                        expiresAt: new Date(Date.now() + THIRTY_DAYS_MS).toISOString(),
                        user: { email: EMAIL },
                    }),
                });
            });
            await context.route(AUTH_PROBE, async route => {
                seenAuthorization = route.request().headers()['authorization'];
                await route.fulfill({
                    status: 200,
                    contentType: 'application/json',
                    body: JSON.stringify({ status: true }),
                });
            });
            await context.route(REGISTRATION, async route => {
                registrationHits++;
                await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: true }) });
            });
            await context.route(CONNECTIONS, async route => {
                await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
            });

            const page = await openExtensionPage(context, extensionId, LOGIN_ROUTE);

            // The shipped build, with no URL override: this is what proves sign-in is on
            // there, provider buttons included.
            await expect.soft(page.getByTestId('login-github')).toHaveCount(1);
            await expect.soft(page.getByTestId('login-google')).toHaveCount(1);

            await page.locator('#email-login-address').fill(EMAIL);
            await page.getByTestId('email-login-submit').click();
            await expect(page.getByTestId('email-login-sent-notice')).toBeVisible();

            await page.getByTestId('email-login-code').locator('input').first().click();
            await page.keyboard.type(CODE);
            const verify = page.getByTestId('email-login-verify');
            await expect(verify).toBeEnabled();
            await verify.click();

            // After-login with no saved path and no connections lands on the connections list.
            await page.waitForURL(/#\/s3-connections(?:$|\?)/);

            // The account menu is a dropdown at every width, on web as well.
            await page.getByTestId('topbar-account-toggle').click();
            await expect.soft(page.getByTestId('topbar-email')).toHaveText(EMAIL);
            await expect.soft(page.getByTestId('topbar-sign-out')).toBeVisible();
            expect.soft(registrationHits).toBeGreaterThan(0);

            // Both kinds are possible here: there is already an account to save into.
            await pickConnectionType(page, 's3');
            await expect(page.getByTestId('choose-account-connection')).toBeVisible();
            await page.getByTestId('choose-device-connection').click();
            await expect(page.locator(sel.nameInput)).toBeVisible();

            // A second page load, not a reload: it is the only thing proving the token
            // reached chrome.storage rather than living in memory for one page lifetime,
            // and the only GET /be/auth comes from the APP_INITIALIZER, which returns
            // early on the page where the user signed in.
            await openExtensionPage(context, extensionId, HOME_ROUTE);
            await expect.poll(() => seenAuthorization, { timeout: 10_000 }).toBe(`Bearer ${TOKEN}`);
        });

    test('a first-time sign-in accepts the terms before it reaches the account',
        async ({ context, extensionId }) => {
            let registered = false;
            await context.route(OTP_REQUEST, async route => {
                await route.fulfill({ status: 202, body: '' });
            });
            await context.route(OTP_VERIFY, async route => {
                await route.fulfill({
                    status: 200,
                    contentType: 'application/json',
                    body: JSON.stringify({
                        token: TOKEN,
                        expiresAt: new Date(Date.now() + THIRTY_DAYS_MS).toISOString(),
                        user: { email: EMAIL },
                    }),
                });
            });
            await context.route(AUTH_PROBE, async route => {
                await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: true }) });
            });
            await context.route(REGISTRATION, async route => {
                await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: registered }) });
            });
            await context.route(CONNECTIONS, async route => {
                await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
            });
            await context.route(MCP_TOKENS, async route => {
                await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
            });
            await context.route(PROFILE, async route => {
                if (route.request().method() === 'POST') {
                    registered = true;
                    await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
                    return;
                }
                await route.fulfill({
                    status: 200,
                    contentType: 'application/json',
                    body: JSON.stringify({ id: 1, email: EMAIL, firstName: 'Alex', lastName: 'L', acceptedTermsOfService: false }),
                });
            });

            const page = await openExtensionPage(context, extensionId, LOGIN_ROUTE);
            await page.locator('#email-login-address').fill(EMAIL);
            await page.getByTestId('email-login-submit').click();
            await page.getByTestId('email-login-code').locator('input').first().click();
            await page.keyboard.type(CODE);
            await page.getByTestId('email-login-verify').click();

            // Not the account: the terms first.
            await expect(page).toHaveURL(/#\/my-profile/);
            const terms = page.locator('#acceptedTermsOfService .p-checkbox-input');
            await expect(terms).toBeVisible();

            // PrimeNG's checkbox hides its input; its visible box takes the click.
            await terms.click();
            await page.locator('button[type="submit"]').click();

            await expect(page).toHaveURL(/#\/s3-connections(?:$|\?)/);

            await page.goto(`chrome-extension://${extensionId}/index.html#/mcp`);

            await expect.soft(page).toHaveURL(/#\/mcp$/);
            await expect(page.getByTestId('mcp-new-token')).toBeVisible();
        });
});
