import { test, expect } from '../../fixtures/extension';
import { openExtensionPage, closeExtraPages } from '../../helpers/service-worker';
import { resetExtensionStorage } from '../../helpers/extension-storage';
import { makeBaselineStorage } from '../../fixtures/constants';
import { sel } from '../../helpers/selectors';
import { addOnThisDevice } from '../../helpers/connection-dialog';
import { WEBDAV_BASE, WEBDAV_LOGIN_PAGE, WEBDAV_PASSWORD, WEBDAV_USER } from '../../helpers/webdav-stub';

/**
 * The connect button lives on the connections page (`#/`), not the explorer.
 *
 * It opens on a plain `#/`: the WEBDAV flag ships true, so no `?features=`
 * override is needed and using one would hide the thing the flag flip is for — these
 * specs would keep passing if the shipped default were turned back off. If the button
 * ever goes missing here, check environment.extension-e2e.ts before the selector.
 */
test.describe('adding a WebDAV connection', () => {

    test.beforeEach(async ({ context }) => {
        await resetExtensionStorage(context, makeBaselineStorage());
        await closeExtraPages(context);
    });

    const openConnections = (context: Parameters<typeof openExtensionPage>[0], id: string) =>
        openExtensionPage(context, id, '#/');

    /**
     * The by-hand path. WEBDAV_BASE reads as Nextcloud, so the password field
     * is behind "Enter an app password instead" — which is the one extra click a Nextcloud
     * user who prefers to paste now makes, and the reason it is taken here rather than
     * the address being changed to dodge it.
     */
    async function fill(page: Awaited<ReturnType<typeof openExtensionPage>>, url = WEBDAV_BASE) {
        await addOnThisDevice(page, 'webdav');
        await page.locator('#webdav-url').fill(url);
        await page.locator('#webdav-username').fill(WEBDAV_USER);
        if (await page.locator(sel.webdavTypePassword).isVisible()) {
            await page.locator(sel.webdavTypePassword).click();
        }
        await page.locator('#webdav-password').fill(WEBDAV_PASSWORD);
        await page.locator('#webdav-name').fill('E2E server');
    }

    test('tests and saves, and the connection appears in the list', async ({ context, extensionId, webdav }) => {
        const page = await openConnections(context, extensionId);

        await fill(page);
        // Save is gated on a passing test, so its enabling is the assertion that the
        // PROPFIND came back 2xx rather than the 401 the next test forces.
        await expect(page.locator(sel.webdavSave)).toBeDisabled();
        await page.locator(sel.webdavTest).click();
        await expect(page.getByText('Connected. The server answered.')).toBeVisible();
        await expect(page.locator(sel.webdavSave)).toBeEnabled();
        await page.locator(sel.webdavSave).click();

        await expect(page.getByText('E2E server')).toBeVisible({ timeout: 15_000 });
        expect.soft(webdav.requests.some(r => r.method === 'PROPFIND'),
            'Test must issue a real PROPFIND, not read a constant').toBe(true);
        expect.soft(webdav.requests.some(r => r.path.endsWith('/status.php')),
            'the probe runs after the grant, so it reaches the server').toBe(true);
    });

    // The counterpart to the test above: everything else about the two runs is identical,
    // so a Test that reported success without reading the response would pass both.
    test('refuses to save when the server rejects the password', async ({ context, extensionId }) => {
        const page = await openConnections(context, extensionId);

        await fill(page);
        await page.locator('#webdav-password').fill('not-the-app-password');
        await page.locator(sel.webdavTest).click();

        await expect(page.getByText(/would not accept that sign-in/i)).toBeVisible();
        await expect(page.locator(sel.webdavSave)).toBeDisabled();
    });

    // Save gates on `tested`, and a credential edited after a green test un-tests it.
    test('un-tests itself when the password changes after a passing test', async ({ context, extensionId }) => {
        const page = await openConnections(context, extensionId);

        await fill(page);
        await page.locator(sel.webdavTest).click();
        await expect(page.locator(sel.webdavSave)).toBeEnabled();

        await page.locator('#webdav-password').fill('something-else');

        await expect(page.locator(sel.webdavSave)).toBeDisabled();
    });

    test('calls the secret an app password once it recognises Nextcloud', async ({ context, extensionId }) => {
        const page = await openConnections(context, extensionId);

        await addOnThisDevice(page, 'webdav');
        await page.locator('#webdav-url').fill(WEBDAV_BASE);
        // The by-hand steps are hidden while signing in would do them; they come back with
        // the field.
        await expect.soft(page.locator(sel.webdavHint)).toHaveCount(0);
        await page.locator(sel.webdavTypePassword).click();

        await expect(page.locator(sel.webdavHint)).toContainText('app password');
        await expect(page.locator(sel.webdavAccountWarning)).toHaveCount(0);
    });

    /**
     * Login Flow v2, end to end through the real extension and its real host grant. The
     * stub plays the server: it hands out a page and a ticket, answers the poll 404 until
     * `approved` flips, then hands back the app password — exactly the wire Nextcloud
     * speaks. What this proves that the unit specs cannot: the page really opens in a new
     * tab, the poll really crosses origins under the grant, and the minted credential
     * really survives into a Test and a Save.
     */
    test('signs in at the server and saves the connection it minted', async ({ context, extensionId, webdav }) => {
        const page = await openConnections(context, extensionId);
        await addOnThisDevice(page, 'webdav');
        await page.locator('#webdav-url').fill(WEBDAV_BASE);
        await page.locator('#webdav-name').fill('Signed-in server');

        const opened = context.waitForEvent('page');
        await page.locator(sel.webdavSignIn).click();
        const signInPage = await opened;
        await expect.soft(signInPage).toHaveURL(WEBDAV_LOGIN_PAGE);
        await expect(page.locator(sel.webdavSignInWaiting)).toBeVisible();
        // At least one "not yet" answered before approving, or the first poll could land
        // after the flip and the count below would read 1.
        const polls = () => webdav.requests.filter(r => r.path === '/login/v2/poll').length;
        await expect.poll(polls).toBeGreaterThan(0);

        // The user approves on their server.
        webdav.state.loginFlow.approved = true;

        // One poll interval, then the same Test a typed password gets.
        await expect(page.getByText('Connected. The server answered.')).toBeVisible({ timeout: 15_000 });
        await page.bringToFront();
        await page.locator(sel.webdavSave).click();

        await expect(page.getByText('Signed-in server')).toBeVisible({ timeout: 15_000 });
        expect.soft(polls(),
            'it polled, rather than being handed the answer on the first try').toBeGreaterThan(1);
    });

    // "Try it, fall back silently": ownCloud and a locked-down Nextcloud answer the start
    // with 404, and that answer IS the detection.
    test('falls back to the password field where the server does not offer sign-in', async ({ context, extensionId, webdav }) => {
        webdav.state.loginFlow.offered = false;
        const page = await openConnections(context, extensionId);
        await addOnThisDevice(page, 'webdav');
        await page.locator('#webdav-url').fill(WEBDAV_BASE);

        await page.locator(sel.webdavSignIn).click();

        await expect(page.locator('#webdav-password')).toBeVisible();
        await expect(page.locator(sel.webdavSignInNote)).toContainText('does not offer sign-in');
        await expect(page.locator(sel.webdavError)).toHaveCount(0);
    });

    // status.php is a known information-disclosure surface and administrators block it.
    test('still connects when the server hides status.php', async ({ context, extensionId, webdav }) => {
        webdav.state.status = null;
        const page = await openConnections(context, extensionId);

        await fill(page);
        await page.locator(sel.webdavTest).click();
        await page.locator(sel.webdavSave).click();

        await expect(page.getByText('E2E server')).toBeVisible({ timeout: 15_000 });
    });

    // Basic auth puts the password on every request, so this is refused before a host
    // grant is even requested — nothing should reach the server.
    test('refuses plain http to a public host before anything is sent', async ({ context, extensionId, webdav }) => {
        const page = await openConnections(context, extensionId);

        await fill(page, 'http://dav.e2e.test/remote.php/dav/files/alice');
        await page.locator(sel.webdavTest).click();

        await expect(page.getByText(/plain http/i)).toBeVisible();
        // Not `requests` — the stub routes https only, so an http request could never be
        // recorded there and the assertion could never fail. The grant prompt is the
        // observable that distinguishes refusing early from refusing late: forCredentials
        // makes the same check, but only after the prompt and the probe have fired.
        await expect(page.locator(sel.hostAccessAllow)).toHaveCount(0);
        await expect(page.locator(sel.webdavSave)).toBeDisabled();
    });
});
