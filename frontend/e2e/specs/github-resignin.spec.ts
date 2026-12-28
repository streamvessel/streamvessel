import { test, expect } from '../fixtures/extension';
import { openExtensionPage, closeExtraPages } from '../helpers/service-worker';
import { resetExtensionStorage, getExtensionStorage } from '../helpers/extension-storage';
import { makeBaselineStorage } from '../fixtures/constants';
import { sel } from '../helpers/selectors';
import { makeGitHubSeed } from '../helpers/github-seed';
import { STUB_ACCESS_TOKEN, STUB_USER_CODE } from '../helpers/github-stub';

// FeaturesService reads ?features= once, in its constructor, so the page has to be
// opened with the parameter rather than through the shared fixture page.
const WITH_FLAG = '#/?features=GITHUB';

/**
 * A connection whose token GitHub has rejected. The stub answers 401 to anything but its
 * own token, and the app deletes a rejected one on the way out — so this is the state a
 * connection is left in, with the record and its name intact.
 */
test.describe('signing a GitHub connection back in', () => {
    const seed = makeGitHubSeed('my repos');

    test.beforeEach(async ({ context, github }) => {
        github.state.repositories = ['octocat/hello-world'];
        await resetExtensionStorage(context, {
            ...makeBaselineStorage(),
            ...seed.storage,
            [`GHT_${seed.id}`]: { accessToken: 'gho_rejected' },
        });
        await closeExtraPages(context);
    });

    test('keeps the connection and its name, and files the new token under it', async ({ context, extensionId }) => {
        const page = await openExtensionPage(context, extensionId, WITH_FLAG);
        const row = page.locator(sel.connectionRow).filter({ hasText: 'my repos' });
        await expect(row).toBeVisible();

        await row.locator(sel.connectionRowGithubSignIn).click();

        // No naming step: the connection already has one.
        await expect(page.locator(sel.githubUserCode)).toHaveText(STUB_USER_CODE);
        await expect(page.locator(sel.githubConnectionName)).toHaveCount(0);
        // Says which connection is being signed back in, so this cannot be mistaken for
        // the flow that makes a new one.
        await expect(page.locator(sel.githubReauthNote)).toContainText('my repos');
        await expect(page.locator(sel.githubUserCode)).toHaveCount(0, { timeout: 20_000 });

        await expect(page.locator(sel.connectionRow)).toHaveCount(1);
        await expect(row).toBeVisible();

        const stored = await getExtensionStorage(context);
        expect((stored[`GHT_${seed.id}`] as { accessToken: string }).accessToken)
            .toBe(STUB_ACCESS_TOKEN);
        // The pending key the dialog wrote is gone with it.
        expect(Object.keys(stored).filter(k => k.startsWith('GHT_github-pending-'))).toEqual([]);
    });

    // Without this the explorer reports a plain "Could not load repositories", which
    // reads as a hiccup worth retrying rather than a sign-in that has to be redone.
    test('offers the way back from the explorer, then lists what it can reach',
        async ({ context, extensionId }) => {
            const page = await openExtensionPage(
                context, extensionId, `#/s3-explorer?open=${seed.id}&features=GITHUB`);

            await expect(page.locator(sel.bucketGithubSignIn)).toBeVisible({ timeout: 20_000 });

            await page.locator(sel.bucketGithubSignIn).click();
            await expect(page.locator(sel.githubUserCode)).toHaveText(STUB_USER_CODE);
            await expect(page.locator(sel.bucketGithubSignIn)).toHaveCount(0, { timeout: 20_000 });

            await expect(page.locator(sel.feRow('code'))).toBeVisible({ timeout: 20_000 });
        });
});
