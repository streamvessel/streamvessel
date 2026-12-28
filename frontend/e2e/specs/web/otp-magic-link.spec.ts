import { test, expect } from '../../fixtures/web';
import { sel } from '../../helpers/selectors';

test.describe('passwordless email login — magic link', () => {

    test('signs in from the emailed link and drops the token from the URL', async ({ page, mockBackend }) => {
        mockBackend.loggedIn = false;

        await page.goto(`/login/verify#token=${mockBackend.validLinkToken}`);

        await expect(page).toHaveURL(/\/s3-connections$/);

        // Acceptance criterion: the token must not survive in the URL.
        expect(page.url()).not.toContain('token=');
        expect(page.url()).not.toContain(mockBackend.validLinkToken);
    });

    test('shows the invalid-link state for a bad token', async ({ page, mockBackend }) => {
        mockBackend.loggedIn = false;

        await page.goto('/login/verify#token=expired-token');

        await expect(page.locator(sel.loginVerifyError)).toBeVisible();
        expect(page.url()).not.toContain('expired-token');

        await page.locator(sel.loginVerifyBack).click();
        await expect(page).toHaveURL(/\/login$/);
    });

    test('shows the invalid-link state when the link carries no token', async ({ page, mockBackend }) => {
        mockBackend.loggedIn = false;

        await page.goto('/login/verify');

        await expect(page.locator(sel.loginVerifyError)).toBeVisible();
    });
});
