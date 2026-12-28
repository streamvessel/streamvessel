import { test, expect } from '../fixtures/extension';
import { openExtensionPage, closeExtraPages } from '../helpers/service-worker';
import { resetExtensionStorage } from '../helpers/extension-storage';
import { makeBaselineStorage } from '../fixtures/constants';
import { sel } from '../helpers/selectors';
import { addOnThisDevice } from '../helpers/connection-dialog';
import { STUB_USER_CODE } from '../helpers/github-stub';

// FeaturesService resolves ?features= once, in its constructor, and the button is read
// into a field initialiser — so this spec opens its own page with the parameter in the
// URL rather than going through the shared extensionPage fixture, which boots without it.
const WITH_FLAG = '#/?features=GITHUB';

test.describe('connecting to GitHub', () => {

    test.beforeEach(async ({ context }) => {
        await resetExtensionStorage(context, makeBaselineStorage());
        await closeExtraPages(context);
    });

    test('shows GitHub as coming soon until the flag is on', async ({ context, extensionId }) => {
        const page = await openExtensionPage(context, extensionId);

        await page.locator(sel.addConnectionButton).click();
        await expect(page.locator(sel.addType('github'))).toBeDisabled();
        await expect(page.locator(sel.addTypeReason('github'))).toHaveText('Coming soon');
    });

    test('signs in, waits for GitHub, and saves a connection', async ({ context, extensionId, github }) => {
        const page = await openExtensionPage(context, extensionId, WITH_FLAG);

        await addOnThisDevice(page, 'github');

        // The host grant is folded in at install, so the dialog opens on the code.
        await expect(page.locator(sel.githubUserCode)).toHaveText(STUB_USER_CODE);

        // The naming step is only reached after the account and its repositories are read.
        await expect(page.locator(sel.githubConnectionName)).toHaveValue('octocat', { timeout: 20_000 });
        await expect(page.locator(sel.githubRepositories)).toContainText('octocat/hello-world');

        // A transport failure is reported as authorization_pending on purpose, so a
        // mis-pathed token route would poll silently rather than fail. Only the log says.
        const exchanges = github.requests.filter(r => r.path === '/login/oauth/access_token');
        expect(exchanges.length).toBeGreaterThan(1);

        await page.locator(sel.githubSave).click();

        const row = page.locator(sel.connectionRow).filter({ hasText: 'octocat' });
        await expect(row).toBeVisible();
        await expect(row).toContainText('github.com');
    });
});
