import { test, expect } from '../fixtures/extension';
import type { Page } from '@playwright/test';
import { openExtensionPage, closeExtraPages } from '../helpers/service-worker';
import { resetExtensionStorage } from '../helpers/extension-storage';
import { makeBaselineStorage } from '../fixtures/constants';
import { sel } from '../helpers/selectors';
import { makeGitHubSeed } from '../helpers/github-seed';

// No flag: it gates only the Connect button. The connector is registered unconditionally,
// so a connection that already exists browses with the flag off.
test.describe('browsing a repository', () => {
    const seed = makeGitHubSeed();

    test.beforeEach(async ({ context, github }) => {
        // One repository, so the picker's automatic choice is not a coin toss.
        github.state.repositories = ['octocat/hello-world'];
        await resetExtensionStorage(context, { ...makeBaselineStorage(), ...seed.storage });
        await closeExtraPages(context);
    });

    async function open(context: Parameters<typeof openExtensionPage>[0], extensionId: string): Promise<Page> {
        const page = await openExtensionPage(
            context, extensionId, `#/s3-explorer?open=${seed.id}`);
        // Seeded explorer_view, so the two-pane view loads. The tree-table shows a
        // repository too; github-tree-view.spec.ts covers it.
        await expect(page.locator(sel.feRow('code'))).toBeVisible({ timeout: 20_000 });
        return page;
    }

    async function into(page: Page, name: string): Promise<void> {
        await page.locator(sel.feRow(name)).dblclick();
    }

    const rowNames = (page: Page) => () => page.locator('tr[data-testid^="file-row-"]')
        .evaluateAll(els => els.map(el => el.getAttribute('data-testid')!.replace('file-row-', '')));

    // A first click on Name handing the order back, a release's assets and an expired
    // artifact are unit specs (file-list, github-releases, github.connector).
    test('opens on the three things a repository holds', async ({ context, extensionId }) => {
        const page = await open(context, extensionId);

        await expect.soft(page.locator(sel.feRow('code'))).toBeVisible();
        await expect.soft(page.locator(sel.feRow('releases'))).toBeVisible();
        await expect.soft(page.locator(sel.feRow('artifacts'))).toBeVisible();
        // A repository is mostly its code, so it opens on code. By name it would open
        // on artifacts.
        await expect.poll(rowNames(page)).toEqual(['code', 'releases', 'artifacts']);
    });

    test('lists every branch and walks into a nested folder', async ({ context, extensionId }) => {
        const page = await open(context, extensionId);

        await into(page, 'code');
        // Every branch, including one with a slash in its name, which the id scheme has
        // to escape without turning it into a folder. The default branch is first and
        // the rest are alphabetical, which is not the order GitHub listed them in.
        await expect.soft(page.locator(sel.feRow('main'))).toBeVisible();
        await expect.soft(page.locator(sel.feRow('docs'))).toBeVisible();
        await expect.soft(page.locator(sel.feRow('release/2.1'))).toBeVisible();
        await expect.poll(rowNames(page)).toEqual(['main', 'docs', 'release/2.1']);

        await into(page, 'main');
        await expect(page.locator(sel.feRow('README.md'))).toBeVisible();
        // Each branch has its own files, so a read that resolved one branch and then
        // fetched another's tree could not pass by looking plausible.
        await expect(page.locator(sel.feRow('GUIDE.md'))).toHaveCount(0);

        await into(page, 'src');
        await into(page, 'deep');
        await expect(page.locator(sel.feRow('nested.ts'))).toBeVisible();
    });
});
