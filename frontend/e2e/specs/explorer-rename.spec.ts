import { test, expect } from '../fixtures/extension';
import { clearBucket, listKeys, seedBucket } from '../helpers/s3';
import { explorerRowByPath, sel } from '../helpers/selectors';
import { expandFolder, openFileRowKebab, openRowMenu } from '../helpers/explorer';

test.describe('Rename (extension mode, MiniStack backend)', () => {
    test.beforeEach(async ({ s3 }) => {
        await clearBucket(s3);
    });

    // Typing over the initial selection is what proves the extension was left out of it.
    test('renames a file from the tree-table menu, keeping its extension',
        async ({ extensionPage, openSeeded, s3 }) => {
            await seedBucket(s3, ['a/notes.txt']);
            await openSeeded();

            await expandFolder(extensionPage, 'a');
            await openRowMenu(extensionPage, 'a/notes.txt', 'Rename');
            const input = extensionPage.locator(sel.renameInput);
            await expect(input).toBeFocused();
            await input.pressSequentially('memo');
            await extensionPage.locator(sel.renameSubmit).click();

            await expect.poll(() => listKeys(s3), { timeout: 15_000 }).toEqual(['a/memo.txt']);
            await expect.soft(extensionPage.locator(explorerRowByPath('a/memo.txt'))).toBeVisible();
            await expect.soft(extensionPage.locator(explorerRowByPath('a/notes.txt'))).toHaveCount(0);
        });

    test('renames a folder from the tree-table, empty subfolder and all',
        async ({ extensionPage, openSeeded, s3 }) => {
            await seedBucket(s3, ['docs/a.txt', 'docs/empty/']);
            await openSeeded();

            await openRowMenu(extensionPage, 'docs', 'Rename');
            await extensionPage.locator(sel.renameInput).fill('papers');
            await extensionPage.locator(sel.renameSubmit).click();

            await expect.poll(() => listKeys(s3), { timeout: 15_000 })
                .toEqual(['papers/a.txt', 'papers/empty/']);
            await expect.soft(extensionPage.locator(explorerRowByPath('papers'))).toBeVisible();
            await expect.soft(extensionPage.locator(explorerRowByPath('docs'))).toHaveCount(0);
        });

    test('renames a file from the toolbar and a folder from the menu in the two-pane view',
        async ({ extensionPage, openSeededExplorerView, s3 }) => {
            await seedBucket(s3, ['docs/readme.txt', 'x.txt']);
            await openSeededExplorerView();

            await extensionPage.locator(sel.feRowCheckbox('x.txt')).click();
            await extensionPage.locator(`${sel.feActionRename} button`).click();
            await extensionPage.locator(sel.renameInput).fill('y.txt');
            await extensionPage.locator(sel.renameSubmit).click();

            await expect.poll(() => listKeys(s3), { timeout: 15_000 })
                .toEqual(['docs/readme.txt', 'y.txt']);
            await expect(extensionPage.locator(sel.feRow('y.txt'))).toBeVisible();

            await openFileRowKebab(extensionPage, 'docs');
            await extensionPage.getByRole('menuitem', { name: 'Rename' }).click();
            await extensionPage.locator(sel.renameInput).fill('guides');
            await extensionPage.locator(sel.renameSubmit).click();

            await expect.poll(() => listKeys(s3), { timeout: 15_000 })
                .toEqual(['guides/readme.txt', 'y.txt']);
            await expect.soft(extensionPage.locator(sel.feRow('guides'))).toBeVisible();
            await expect.soft(extensionPage.locator(sel.feFolderNode('guides'))).toBeVisible();
            await expect.soft(extensionPage.locator(sel.feRow('docs'))).toHaveCount(0);
        });

});
