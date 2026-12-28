import { type BrowserContext, type Locator, type Page } from '@playwright/test';
import { test, expect } from '../fixtures/extension';
import { DESKTOP_VIEWPORT } from '../fixtures/constants';
import { MINISTACK_PORT } from '../env';
import { clearBucket, listKeys, seedBucket } from '../helpers/s3';
import { explorerRowByPath, sel } from '../helpers/selectors';
import { openExplorerView, sendHeldDelete } from '../helpers/explorer';
import { makeConnectionSeed } from '../helpers/connection-seed';
import { setExtensionStorage } from '../helpers/extension-storage';

const fileList = `${sel.feFileList} table[data-keyboard-list]`;
const treeList = `${sel.explorerTree} table[data-keyboard-list]`;

/** Holds each S3 DELETE for `ms`, so the Delete button is disabled only after focus came back to it. */
async function delayDeletes(page: Page, ms: number): Promise<string[]> {
    const deleted: string[] = [];
    await page.route(new RegExp(`:${MINISTACK_PORT}/`), async route => {
        const request = route.request();
        if (request.method() === 'DELETE') {
            deleted.push(new URL(request.url()).pathname);
            await new Promise(resolve => setTimeout(resolve, ms));
        }
        await route.continue();
    });
    return deleted;
}

const PANE = 'app-explorer-pane';
const ADD_PANE = '[data-testid="add-pane"]';

/** Two Explorer panes at the bucket root. */
async function openTwoPanes(
    page: Page, context: BrowserContext, extensionId: string, flags: string,
): Promise<{ left: Locator; right: Locator }> {
    const seed = makeConnectionSeed();
    await setExtensionStorage(context, { [seed.storageKey]: seed.record });
    await page.goto(`chrome-extension://${extensionId}/index.html#/s3-explorer?open=${seed.id}&features=${flags}`);
    await page.reload();
    await expect(page.locator(sel.explorerTree)).toBeVisible({ timeout: 15_000 });
    await openExplorerView(page);
    await page.setViewportSize(DESKTOP_VIEWPORT);
    await page.locator(ADD_PANE).click();
    const panes = page.locator(PANE);
    await expect(panes).toHaveCount(2);
    return { left: panes.nth(0), right: panes.nth(1) };
}

test.describe('Keyboard (extension mode, MiniStack backend)', () => {
    test.beforeEach(async ({ s3 }) => {
        await clearBucket(s3);
    });

    // Rows sort folders first, then names A-Z: a, b.txt, c.txt.
    test('moves, ticks, opens and goes up in the Explorer view',
        async ({ extensionPage, openSeededExplorerView, s3 }) => {
            await seedBucket(s3, ['a/x.txt', 'b.txt', 'c.txt']);
            await openSeededExplorerView();
            const list = extensionPage.locator(fileList);
            const row = (name: string) => extensionPage.locator(sel.feRow(name));

            await expect(row('b.txt')).toBeVisible({ timeout: 15_000 });
            await expect.soft(row('b.txt').locator('input[type="checkbox"]')).toHaveAttribute('tabindex', '-1');
            await list.focus();
            await expect(row('a')).toHaveClass(/is-current/);

            await extensionPage.keyboard.press('ArrowDown');
            await expect(row('b.txt')).toHaveClass(/is-current/);
            await extensionPage.keyboard.press('Space');
            await expect(row('b.txt')).toHaveClass(/is-selected/);
            await extensionPage.keyboard.down('Shift');
            await extensionPage.keyboard.press('ArrowDown');
            await expect(row('c.txt')).toHaveClass(/is-selected/);
            await extensionPage.keyboard.press('ArrowUp');
            await extensionPage.keyboard.up('Shift');
            await expect.soft(row('c.txt')).not.toHaveClass(/is-selected/);
            await expect.soft(row('b.txt')).toHaveClass(/is-selected/);
            await extensionPage.keyboard.press('Escape');
            await expect.soft(row('b.txt')).not.toHaveClass(/is-selected/);

            await extensionPage.keyboard.press('Home');
            await extensionPage.keyboard.press('Enter');
            await expect(row('x.txt')).toBeVisible();
            await expect(list).toBeFocused();
            await extensionPage.keyboard.press('Backspace');
            await expect(row('b.txt')).toBeVisible();
            // Going up lands on the folder just left, not on the first row.
            await expect.soft(row('a')).toHaveClass(/is-current/);

            await extensionPage.keyboard.press('c');
            await expect(row('c.txt')).toHaveClass(/is-current/);
        });

    test('keeps focus on the list after a delete',
        async ({ extensionPage, openSeededExplorerView, s3 }) => {
            await seedBucket(s3, ['b.txt', 'c.txt']);
            const deleted = await delayDeletes(extensionPage, 500);
            await openSeededExplorerView();
            const list = extensionPage.locator(fileList);

            await expect(extensionPage.locator(sel.feRow('b.txt'))).toBeVisible({ timeout: 15_000 });
            await list.focus();
            await extensionPage.keyboard.press('Space');
            await extensionPage.locator(`${sel.feActionDelete} button`).click();
            // A single file goes without a prompt and is held for its Undo; send it now.
            await sendHeldDelete(extensionPage);

            await expect(extensionPage.locator(sel.feRow('b.txt'))).toHaveCount(0, { timeout: 15_000 });
            await expect.poll(() => deleted.length, { timeout: 15_000 }).toBe(1);
            await expect.soft(list).toBeFocused();
            await expect.soft(extensionPage.locator(sel.feRow('c.txt'))).toHaveClass(/is-current/);
        });

    test('lists the keys with ?, and Escape closes it without touching the ticks',
        async ({ extensionPage, openSeededExplorerView, s3 }) => {
            await seedBucket(s3, ['b.txt']);
            await openSeededExplorerView();

            const row = extensionPage.locator(sel.feRow('b.txt'));
            await expect(row).toBeVisible({ timeout: 15_000 });
            const list = extensionPage.locator(fileList);
            await list.focus();
            await extensionPage.keyboard.press('Space');
            await expect(row).toHaveClass(/is-selected/);
            await extensionPage.keyboard.press('?');

            const keys = extensionPage.getByTestId('shortcut-list');
            await expect(keys).toBeVisible();
            await expect(keys).toBeFocused();
            await expect(keys.getByRole('row', { name: /Rename/ })).toContainText('F2');

            await extensionPage.keyboard.press('Escape');
            await expect(keys).toBeHidden();
            await expect(row).toHaveClass(/is-selected/);
            await expect(list).toBeFocused();
        });

    test('copies with Ctrl+C and pastes with Ctrl+V into another folder in the Explorer view',
        async ({ extensionPage, openSeededExplorerView, s3 }) => {
            await seedBucket(s3, ['a/x.txt', 'b.txt', 'c.txt']);
            await openSeededExplorerView();
            const list = extensionPage.locator(fileList);
            const row = (name: string) => extensionPage.locator(sel.feRow(name));

            await expect(row('b.txt')).toBeVisible({ timeout: 15_000 });
            await list.focus();
            await extensionPage.keyboard.press('ArrowDown');
            await extensionPage.keyboard.press('Space');
            await extensionPage.keyboard.press('ArrowDown');
            await extensionPage.keyboard.press('Space');
            await expect(row('b.txt')).toHaveClass(/is-selected/);
            await expect(row('c.txt')).toHaveClass(/is-selected/);
            await extensionPage.keyboard.press('ControlOrMeta+c');
            await expect(extensionPage.locator(sel.clipboardStrip)).toBeVisible();

            await extensionPage.keyboard.press('Home');
            await extensionPage.keyboard.press('Enter');
            await expect(row('x.txt')).toBeVisible();
            await extensionPage.keyboard.press('ControlOrMeta+v');

            await expect.poll(() => listKeys(s3), { timeout: 15_000 })
                .toEqual(['a/b.txt', 'a/c.txt', 'a/x.txt', 'b.txt', 'c.txt']);
            await expect.soft(row('b.txt')).toBeVisible();
            await expect.soft(row('c.txt')).toBeVisible();
        });

    test('deletes the row ticked with the mouse with Delete, and the arrows still move',
        async ({ extensionPage, openSeededExplorerView, s3 }) => {
            await seedBucket(s3, ['b.txt', 'c.txt', 'd.txt']);
            await openSeededExplorerView();
            const list = extensionPage.locator(fileList);
            const row = (name: string) => extensionPage.locator(sel.feRow(name));

            await expect(row('b.txt')).toBeVisible({ timeout: 15_000 });
            await extensionPage.locator(sel.feRowCheckbox('b.txt')).click();
            await expect(row('b.txt')).toHaveClass(/is-selected/);
            await extensionPage.keyboard.press('Delete');
            await sendHeldDelete(extensionPage);

            await expect.poll(() => listKeys(s3), { timeout: 15_000 }).toEqual(['c.txt', 'd.txt']);
            await expect(row('b.txt')).toHaveCount(0, { timeout: 15_000 });
            await expect(list).toBeFocused();
            await extensionPage.keyboard.press('ArrowDown');
            await expect(row('d.txt')).toHaveClass(/is-current/);
        });

    test('renames the current row with F2, ticks all with Ctrl+A, and says why F2 is refused',
        async ({ extensionPage, openSeededExplorerView, s3 }) => {
            await seedBucket(s3, ['b.txt', 'c.txt']);
            await openSeededExplorerView();
            const list = extensionPage.locator(fileList);
            const row = (name: string) => extensionPage.locator(sel.feRow(name));

            await expect(row('b.txt')).toBeVisible({ timeout: 15_000 });
            await list.focus();
            await extensionPage.keyboard.press('F2');
            await extensionPage.locator(sel.renameInput).fill('z.txt');
            await extensionPage.locator(sel.renameSubmit).click();

            await expect.poll(() => listKeys(s3), { timeout: 15_000 }).toEqual(['c.txt', 'z.txt']);
            await expect(row('z.txt')).toHaveClass(/is-current/, { timeout: 15_000 });
            await expect(list).toBeFocused();

            await extensionPage.keyboard.press('ControlOrMeta+a');
            await expect.soft(row('c.txt')).toHaveClass(/is-selected/);
            await expect.soft(row('z.txt')).toHaveClass(/is-selected/);
            await extensionPage.keyboard.press('F2');
            await expect(extensionPage.locator('.p-toast-message', { hasText: 'Select one item to rename.' }))
                .toBeVisible();
            await expect(extensionPage.locator(sel.renameInput)).toHaveCount(0);
        });

    test('makes a folder with Alt+N, searches with /, and shows Properties with Alt+Enter',
        async ({ extensionPage, openSeededExplorerView, s3 }) => {
            await seedBucket(s3, ['b.txt']);
            await openSeededExplorerView();
            const list = extensionPage.locator(fileList);
            const row = (name: string) => extensionPage.locator(sel.feRow(name));

            await expect(row('b.txt')).toBeVisible({ timeout: 15_000 });
            await list.focus();
            await extensionPage.keyboard.press('Alt+KeyN');
            const nameInput = extensionPage.locator(sel.createFolderInput);
            await expect(nameInput).toBeVisible();
            await expect(nameInput).toBeFocused();
            await nameInput.pressSequentially('new');
            await nameInput.press('Enter');
            await expect(row('new')).toHaveClass(/is-current/, { timeout: 15_000 });
            await expect(list).toBeFocused();

            await extensionPage.keyboard.press('/');
            await expect(extensionPage.locator(sel.searchDialog)).toBeVisible();
            await extensionPage.keyboard.press('Escape');
            await expect(extensionPage.locator(sel.searchDialog)).toBeHidden();
            await expect(list).toBeFocused();

            await extensionPage.keyboard.press('Alt+Enter');
            await expect(extensionPage.locator('.p-toast-message', { hasText: 'Properties are shown for files only.' }))
                .toBeVisible();
            await extensionPage.keyboard.press('ArrowDown');
            await expect(row('b.txt')).toHaveClass(/is-current/);
            await extensionPage.keyboard.press('Alt+Enter');
            await expect(extensionPage.locator('[data-testid="properties-save"]')).toBeVisible({ timeout: 15_000 });
        });

    test('copies, pastes and renames with keys in the tree view',
        async ({ extensionPage, openSeeded, s3 }) => {
            await seedBucket(s3, ['docs/a.txt', 'z.txt']);
            await openSeeded();
            const docs = extensionPage.locator(explorerRowByPath('docs'));
            const z = extensionPage.locator(explorerRowByPath('z.txt'));

            await expect(docs).toBeVisible({ timeout: 15_000 });
            await extensionPage.locator(treeList).focus();
            await extensionPage.keyboard.press('ArrowDown');
            await expect(z).toHaveClass(/is-current/);
            await extensionPage.keyboard.press('ControlOrMeta+c');
            await expect(extensionPage.locator(sel.clipboardStrip)).toBeVisible();
            await extensionPage.keyboard.press('ArrowUp');
            await expect(docs).toHaveClass(/is-current/);
            await extensionPage.keyboard.press('ControlOrMeta+v');
            await expect.poll(() => listKeys(s3), { timeout: 15_000 }).toEqual(['docs/a.txt', 'docs/z.txt', 'z.txt']);

            // Repeating is safe: ArrowRight opens docs, then steps onto a file, where it does nothing.
            await expect(async () => {
                await extensionPage.keyboard.press('ArrowRight');
                await expect(extensionPage.locator(explorerRowByPath('docs/z.txt'))).toBeVisible({ timeout: 2_000 });
            }).toPass({ timeout: 15_000 });
            await extensionPage.keyboard.press('End');
            await expect(z).toHaveClass(/is-current/);
            await extensionPage.keyboard.press('F2');
            await extensionPage.locator(sel.renameInput).fill('y.txt');
            await extensionPage.locator(sel.renameSubmit).click();

            await expect.poll(() => listKeys(s3), { timeout: 15_000 }).toEqual(['docs/a.txt', 'docs/z.txt', 'y.txt']);
            await expect(extensionPage.locator(explorerRowByPath('y.txt'))).toHaveClass(/is-current/, { timeout: 15_000 });
        });

    test('copies to the other pane with F5 after confirming',
        async ({ extensionPage, context, extensionId, s3 }) => {
            await seedBucket(s3, ['a/x.txt', 'b/y.txt']);
            const { left, right } = await openTwoPanes(extensionPage, context, extensionId, 'PANE_FUNCTION_KEYS');

            await left.locator(sel.feRowName('a')).dblclick();
            await expect(left.locator(sel.feRow('x.txt'))).toBeVisible({ timeout: 15_000 });
            await right.locator(sel.feRowName('b')).dblclick();
            await expect(right.locator(sel.feRow('y.txt'))).toBeVisible({ timeout: 15_000 });

            await left.locator(fileList).focus();
            await extensionPage.keyboard.press('End');
            await expect(left.locator(sel.feRow('x.txt'))).toHaveClass(/is-current/);
            await extensionPage.keyboard.press('F5');

            await expect(extensionPage.locator('#pane-transfer-' + await right.getAttribute('data-pane-id'))).toBeFocused();
            await extensionPage.keyboard.press('Enter');
            await expect(extensionPage.getByTestId('pane-transfer')).toBeHidden();

            await expect.poll(() => listKeys(s3), { timeout: 15_000 })
                .toEqual(['a/x.txt', 'b/x.txt', 'b/y.txt']);
        });

});
