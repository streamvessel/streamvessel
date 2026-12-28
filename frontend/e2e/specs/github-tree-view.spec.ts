import { test, expect } from '../fixtures/extension';
import type { BrowserContext, Page } from '@playwright/test';
import { DESKTOP_VIEWPORT, makeBaselineStorage } from '../fixtures/constants';
import { MINISTACK_DEFAULT_BUCKET } from '../fixtures/ministack';
import { getExtensionStorage, resetExtensionStorage } from '../helpers/extension-storage';
import { expandFolder, openRowMenu, pickFromBucketSelector } from '../helpers/explorer';
import { explorerRowByPath, sel } from '../helpers/selectors';
import { makeConnectionSeed } from '../helpers/connection-seed';
import { makeGitHubSeed } from '../helpers/github-seed';
import { clearBucket, getObjectBody, listKeys, seedBucket } from '../helpers/s3';

const REPOSITORY = 'octocat/hello-world';
const GITHUB_CONNECTION = 'e2e github tree';
const S3_CONNECTION = 'e2e bucket';

// Distinct from seedBucket's `seed:<key>` bodies, so the assertion cannot pass on an
// object some other spec left behind.
const FILE_BODY = 'bytes that left the repository, tree view\n';

// A whole app boot, a repository listing and a relayed transfer do not fit the 30s default.
test.describe.configure({ timeout: 60_000 });

// The tree-table, not the two-pane Explorer: a repository has to render in both views.
test.describe('a repository in the tree-table (extension mode)', () => {
    const githubSeed = makeGitHubSeed(GITHUB_CONNECTION);
    const s3Seed = makeConnectionSeed({
        connectionName: S3_CONNECTION,
        bucketPath: MINISTACK_DEFAULT_BUCKET,
    });

    // 'tree-table' is what puts this file's whole point on screen; the seed defaults to
    // the Explorer view, which github-browse.spec.ts covers.
    const storage = {
        ...githubSeed.storage,
        [s3Seed.storageKey]: s3Seed.record,
        explorer_view: 'tree-table',
    };

    // extensionPage is requested for ordering: its fixture resets chrome.storage, which
    // would otherwise wipe the records written below and leave nothing to open.
    test.beforeEach(async ({ context, github, extensionPage }) => {
        expect(extensionPage).toBeTruthy();
        // One repository, so the selector's automatic choice is not a coin toss.
        github.state.repositories = [REPOSITORY];
        await resetExtensionStorage(context, { ...makeBaselineStorage(), ...storage });
    });

    async function open(page: Page, extensionId: string): Promise<void> {
        await page.setViewportSize(DESKTOP_VIEWPORT);
        // A full document load rather than a hash change: the seeded explorer_view is
        // read when the state service hydrates, which a same-document navigation races.
        await page.goto('about:blank');
        await page.goto(
            `chrome-extension://${extensionId}/index.html#/s3-explorer?open=${githubSeed.id}`);
        await expect(page.locator(explorerRowByPath('code'))).toBeVisible({ timeout: 20_000 });
    }

    async function savedExpandedPaths(context: BrowserContext): Promise<string[]> {
        const all = await getExtensionStorage(context);
        return Object.entries(all)
            .filter(([key]) => key.startsWith('es2_:'))
            .flatMap(([, value]) => value as string[]);
    }

    test('opens on the three things a repository holds', async ({ extensionPage, extensionId }) => {
        await open(extensionPage, extensionId);

        await expect.soft(extensionPage.locator(explorerRowByPath('releases'))).toBeVisible();
        await expect.soft(extensionPage.locator(explorerRowByPath('artifacts'))).toBeVisible();
        // The order the connector asked for, in this view too: it keeps its own row type,
        // so the rank has to be carried across into it rather than read off the listing.
        await expect.poll(() => extensionPage.locator('tr[data-testid^="explorer-row-"]')
            .evaluateAll(els => els.map(el =>
                el.getAttribute('data-testid')!.replace('explorer-row-', ''))))
            .toEqual(['code', 'releases', 'artifacts']);
        // Nothing here can change a repository, and the toolbar has to say so. Create
        // folder is greyed rather than hidden; Search is withdrawn outright.
        await expect.soft(extensionPage.locator(`${sel.feActionCreateFolder} button`)).toBeDisabled();
        await expect.soft(extensionPage.locator(sel.searchButton)).toHaveCount(0);
    });

    test('expands a branch onto its files', async ({ extensionPage, extensionId }) => {
        await open(extensionPage, extensionId);

        await expandFolder(extensionPage, 'code');
        // Including a branch with a slash in its name, which the id scheme escapes — the
        // row would otherwise read as a folder called 'release' holding a '2.1'.
        await expect(extensionPage.locator(explorerRowByPath('code/release/2.1')))
            .toBeVisible({ timeout: 20_000 });

        await expandFolder(extensionPage, 'code/main');
        await expect(extensionPage.locator(explorerRowByPath('code/main/README.md')))
            .toBeVisible({ timeout: 20_000 });
        // Each branch has its own files, so a read that resolved one branch and then
        // fetched another's tree could not pass by looking plausible.
        await expect(extensionPage.locator(explorerRowByPath('code/main/GUIDE.md'))).toHaveCount(0);
    });

    // The restore path: a saved folder is re-opened from the address it was saved under.
    // Asking for a whole-repository listing instead left the tree in the error state
    // before its root was ever listed, which is what kept this view S3-only.
    test('re-opens the folders left expanded after a reload', async ({
        extensionPage, extensionId, context,
    }) => {
        await open(extensionPage, extensionId);

        await expandFolder(extensionPage, 'code');
        await expect(extensionPage.locator(explorerRowByPath('code/main')))
            .toBeVisible({ timeout: 20_000 });
        await expandFolder(extensionPage, 'code/main');
        await expect(extensionPage.locator(explorerRowByPath('code/main/src')))
            .toBeVisible({ timeout: 20_000 });

        // The expanded-path write is fire-and-forget, so a reload can outrun it.
        await expect.poll(() => savedExpandedPaths(context), { timeout: 10_000 })
            .toContain('code/main/');

        await open(extensionPage, extensionId);

        // No click: both levels come back, and the rows under the deeper one with them.
        await expect(extensionPage.locator(explorerRowByPath('code/main/README.md')))
            .toBeVisible({ timeout: 20_000 });
    });

    test('copies a file out of a repository into a bucket', async ({
        extensionPage, extensionId, github, s3,
    }) => {
        github.state.fileContent = FILE_BODY;
        await clearBucket(s3);
        await seedBucket(s3, ['in/.keep']);

        await open(extensionPage, extensionId);
        await expandFolder(extensionPage, 'code');
        await expect(extensionPage.locator(explorerRowByPath('code/main')))
            .toBeVisible({ timeout: 20_000 });
        await expandFolder(extensionPage, 'code/main');

        await openRowMenu(extensionPage, 'code/main/README.md', 'Copy');

        // Not a reload: the clipboard lives in an SvModule-provided service, so a
        // document load would empty it and the paste below would pass for no reason.
        await pickFromBucketSelector(extensionPage, 0, S3_CONNECTION);
        await expect(extensionPage.locator(explorerRowByPath('in')))
            .toBeVisible({ timeout: 20_000 });
        await openRowMenu(extensionPage, 'in', 'Paste');

        await expect.poll(() => listKeys(s3), { timeout: 25_000 })
            .toEqual(['in/.keep', 'in/README.md']);
        // The stub answers every contents request with the same body, so presence alone
        // would pass on an empty object.
        expect(await getObjectBody(s3, 'in/README.md')).toBe(FILE_BODY);
    });
});
