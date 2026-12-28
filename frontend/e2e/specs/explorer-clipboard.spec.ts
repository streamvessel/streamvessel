import { test, expect } from '../fixtures/extension';
import { clearBucket, getObjectBody, listKeys, seedBucket } from '../helpers/s3';
import { explorerRowByPath, sel } from '../helpers/selectors';
import { expandFolder, openFileRowKebab, openFolderNodeKebab, openRowMenu } from '../helpers/explorer';
import { MINISTACK_PORT } from '../env';

test.describe('Explorer clipboard (extension mode, MiniStack backend)', () => {
    test.beforeEach(async ({ s3 }) => {
        await clearBucket(s3);
    });

    test('Copy then Paste leaves the file in both folders', async ({ extensionPage, openSeeded, s3 }) => {
        await seedBucket(s3, ['a/file.txt', 'b/.placeholder']);
        await openSeeded();

        await expandFolder(extensionPage, 'a');
        await openRowMenu(extensionPage, 'a/file.txt', 'Copy');
        await openRowMenu(extensionPage, 'b', 'Paste');

        await expect.poll(() => listKeys(s3), { timeout: 15_000 })
            .toEqual(['a/file.txt', 'b/.placeholder', 'b/file.txt']);
        expect(await getObjectBody(s3, 'b/file.txt')).toBe(await getObjectBody(s3, 'a/file.txt'));
    });

    // The two-pane view renders the same menu through the same action layer, so
    // one crossing is enough to catch a wiring break the tree-table would hide.
    test('the two-pane view pastes onto a folder node', async ({ extensionPage, openSeededExplorerView, s3 }) => {
        await seedBucket(s3, ['docs/readme.txt', 'out/.placeholder']);
        await openSeededExplorerView();
        await extensionPage.locator(sel.feRow('docs')).dblclick();

        await openFileRowKebab(extensionPage, 'readme.txt');
        await extensionPage.getByRole('menuitem', { name: 'Copy' }).click();
        await openFolderNodeKebab(extensionPage, 'out');
        await extensionPage.getByRole('menuitem', { name: 'Paste' }).click();

        await expect.poll(() => listKeys(s3), { timeout: 15_000 })
            .toEqual(['docs/readme.txt', 'out/.placeholder', 'out/readme.txt']);
    });

    // Routed on the page, not the context: the fixture's context is worker-scoped, so
    // a route on it would leak into neighbouring specs.
    test('a failed move keeps the cut on the clipboard', async ({ extensionPage, openSeeded, s3 }) => {
        await seedBucket(s3, ['a/file.txt', 'b/.placeholder']);
        await openSeeded();

        // On the copy header, not the method: uploads and create-folder also PUT here.
        await extensionPage.route(new RegExp(`:${MINISTACK_PORT}/`), async route => {
            if (route.request().headers()['x-amz-copy-source']) {
                await route.abort();
                return;
            }
            await route.continue().catch(() => { /* torn down with the failed transfer */ });
        });

        await expandFolder(extensionPage, 'a');
        await openRowMenu(extensionPage, 'a/file.txt', 'Cut');
        await openRowMenu(extensionPage, 'b', 'Paste');

        // The Failed group is not in the default-collapsed set, so its row is
        // visible as soon as it exists -- but the SDK retries the aborted request
        // before the error surfaces.
        await expect(extensionPage.locator(sel.transferGroupToggle('failed')))
            .toContainText('Failed', { timeout: 20_000 });
        await expect(extensionPage.locator(sel.transferFailed('file.txt'))).toBeVisible();
        await expect(extensionPage.locator(sel.clipboardStrip)).toContainText('Cut file.txt');
        await expect(extensionPage.locator(explorerRowByPath('a/file.txt'))).toHaveClass(/is-cut/);
        expect(await listKeys(s3)).toEqual(['a/file.txt', 'b/.placeholder']);
    });
});

// The tree-table's toolbar bindings are invisible to Karma: every describe there uses
// NO_ERRORS_SCHEMA, so app-explorer-actions is an unknown element and its bindings are
// discarded. These are the only checks that the toolbar is wired at all.
test.describe('Explorer clipboard toolbar and strip (extension mode, MiniStack backend)', () => {
    test.beforeEach(async ({ s3 }) => {
        await clearBucket(s3);
    });

    test('the strip names what is held, and Clear withdraws Paste with it',
        async ({ extensionPage, openSeeded, s3 }) => {
            await seedBucket(s3, ['a/x.txt', 'b/.placeholder']);
            await openSeeded();

            await expect(extensionPage.locator(sel.clipboardStrip)).toHaveCount(0);

            await expandFolder(extensionPage, 'a');
            await openRowMenu(extensionPage, 'a/x.txt', 'Copy');

            await expect(extensionPage.locator(sel.clipboardStrip)).toContainText('Copied x.txt');

            await extensionPage.locator(sel.clipboardStripClear).click();

            await expect(extensionPage.locator(sel.clipboardStrip)).toHaveCount(0);
            await expect(extensionPage.locator(`${sel.feActionPaste} button`)).toBeDisabled();
        });
});
