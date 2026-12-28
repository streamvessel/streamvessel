import { test, expect } from '../../fixtures/web';
import { sel } from '../../helpers/selectors';

test.describe('passwordless email login — code', () => {

    test('signs in with a 6-digit code', async ({ page, mockBackend }) => {
        mockBackend.loggedIn = false;

        await page.goto('/login');

        await page.locator(sel.emailLoginAddress).fill('alex@example.com');
        await page.locator(sel.emailLoginSubmit).click();

        await expect(page.locator(sel.emailLoginSentNotice)).toBeVisible();
        await expect(page.locator(sel.emailLoginSentNotice)).toContainText('alex@example.com');
        expect(mockBackend.otpRequests).toEqual(['alex@example.com']);

        // p-inputOtp renders six sibling <input>s under its host. Focusing the first
        // and typing advances through them via nextElementSibling, and each keystroke
        // writes one token, so the bound control ends up holding the whole code.
        await page.locator(sel.emailLoginCode).locator('input').first().click();
        await page.keyboard.type(mockBackend.validCode);

        await page.locator(sel.emailLoginVerify).click();

        await expect(page).toHaveURL(/\/s3-connections$/);
    });

    test('shows one generic message for a wrong code', async ({ page, mockBackend }) => {
        mockBackend.loggedIn = false;

        await page.goto('/login');
        await page.locator(sel.emailLoginAddress).fill('alex@example.com');
        await page.locator(sel.emailLoginSubmit).click();
        await expect(page.locator(sel.emailLoginSentNotice)).toBeVisible();

        await page.locator(sel.emailLoginCode).locator('input').first().click();
        await page.keyboard.type('000000');
        await page.locator(sel.emailLoginVerify).click();

        await expect(page.locator(sel.emailLoginCodeError)).toBeVisible();
        await expect(page).toHaveURL(/\/login$/);
    });

    test('keeps the user on the address step when the request fails', async ({ page, mockBackend }) => {
        mockBackend.loggedIn = false;

        // A 403 is what a missing CSRF token returns, and a 404 is what an undeployed
        // backend returns. Neither may look like success. Registered after the
        // fixture's handler, so Playwright's LIFO matching picks this one.
        await page.route(/\/be\/auth\/otp\/request/, route =>
            route.fulfill({ status: 403, contentType: 'application/json', body: '{}' }));

        await page.goto('/login');
        await page.locator(sel.emailLoginAddress).fill('alex@example.com');
        await page.locator(sel.emailLoginSubmit).click();

        await expect(page.locator(sel.emailLoginSendError)).toBeVisible();
        await expect(page.locator(sel.emailLoginSentNotice)).toHaveCount(0);
    });
});
