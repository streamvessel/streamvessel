import { test, expect } from '../fixtures/extension';
import { makeBaselineStorage } from '../fixtures/constants';
import { resetExtensionStorage } from '../helpers/extension-storage';
import { closeExtraPages, openExtensionPage } from '../helpers/service-worker';
import { rowByName, sel } from '../helpers/selectors';

const EMAIL = 'user@example.com';
const CODE = '123456';

// FeaturesService resolves ?features= once, in its constructor, so the override only
// takes on a page loaded from scratch — never on a same-document hash change.
const LOGIN_ROUTE = '#/login?features=-DISABLE_LOGIN';
const CONNECTIONS_ROUTE = '#/s3-connections?features=-DISABLE_LOGIN';

test.describe('Account connections (extension mode)', () => {

    test.beforeEach(async ({ context }) => {
        await resetExtensionStorage(context, makeBaselineStorage());
        await closeExtraPages(context);
    });

    // The context outlives the test, so a signed-in profile would follow it.
    test.afterEach(async ({ context }) => {
        await resetExtensionStorage(context, makeBaselineStorage());
    });

    test('refuses a code the stub did not issue', async ({ context, extensionId }) => {
        const page = await openExtensionPage(context, extensionId, LOGIN_ROUTE);
        await page.locator('#email-login-address').fill(EMAIL);
        await page.getByTestId('email-login-submit').click();
        await expect(page.getByTestId('email-login-sent-notice')).toBeVisible();

        await page.getByTestId('email-login-code').locator('input').first().click();
        await page.keyboard.type('999999');
        await page.getByTestId('email-login-verify').click();

        await expect(page.getByTestId('email-login-code-error')).toBeVisible();
    });

    test('signs in against the stub, lists an account connection and deletes it',
        async ({ context, extensionId, mockBackend }) => {
            mockBackend.seedConnection({
                connectionId: 'acc-1',
                connectionName: 'Account bucket',
                serviceEndpoint: 'https://s3.eu-west-1.amazonaws.com',
                accessKey: 'AKIAEXAMPLE',
                type: 'cloud',
            });

            const page = await openExtensionPage(context, extensionId, LOGIN_ROUTE);
            await page.locator('#email-login-address').fill(EMAIL);
            await page.getByTestId('email-login-submit').click();
            await expect(page.getByTestId('email-login-sent-notice')).toBeVisible();

            await page.getByTestId('email-login-code').locator('input').first().click();
            await page.keyboard.type(CODE);
            const verify = page.getByTestId('email-login-verify');
            await expect(verify).toBeEnabled();
            await verify.click();
            // Waited for, not asserted on: the token is stored asynchronously, and a page
            // opened before it lands hydrates as signed out.
            await expect(page).toHaveURL(/#\/s3-explorer/);

            // Routing sent that page to the explorer, which shows no connection rows.
            const listing = await openExtensionPage(context, extensionId, CONNECTIONS_ROUTE);
            const row = listing.locator(rowByName('Account bucket'));
            await expect(row).toBeVisible();

            await row.locator(sel.connectionRowDelete).click();
            await listing.locator(sel.confirmDialogAccept).click();

            await expect(row).toHaveCount(0);
        });
});
