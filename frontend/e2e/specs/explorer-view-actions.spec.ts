import { type Locator } from '@playwright/test';
import { test, expect } from '../fixtures/extension';
import { clearBucket, getObjectBody, listKeys, seedBucket } from '../helpers/s3';
import { dragRowToRow, dropFilesOnRow } from '../helpers/dnd';
import { MINISTACK_DEFAULT_BUCKET } from '../fixtures/ministack';
import { sel, explorerRowByPath, explorerRowCheckboxByPath } from '../helpers/selectors';
import { pickFiles } from '../helpers/upload';
import { openFileRowKebab, sendHeldDelete } from '../helpers/explorer';

// Parity coverage for the two-pane Explorer view's toolbar actions.
//
// These run in EXTENSION mode against MiniStack because that is the only place a
// real mutation can be observed: the chromium-web project's mocked backend
// (e2e/fixtures/web.ts) serves connection CRUD and GET /be/api/s3/list/page only, with
// no route for upload, delete, create-folder or copy/move. Extension mode also
// exercises the direct AWS SDK path rather than /be/api/..., which is the code
// these actions actually run.

// The two-pane view's Upload sits inside its own action group.
const FE_UPLOAD_TRIGGER = `${sel.feActionUpload} ${sel.explorerUploadButton}`;

test.describe('Explorer view toolbar actions (extension mode, MiniStack backend)', () => {
    test.beforeEach(async ({ s3 }) => {
        await clearBucket(s3);
    });

    test('uploads into the current folder, not the bucket root', async ({ extensionPage, openSeededExplorerView, s3 }) => {
        await seedBucket(s3, ['docs/readme.txt']);
        await openSeededExplorerView();

        // Drill into docs/ so the toolbar's target is that folder.
        await extensionPage.locator(sel.feRow('docs')).dblclick();
        await expect(extensionPage.locator(sel.feRow('readme.txt'))).toBeVisible();

        await pickFiles(extensionPage, [{ name: 'hello.txt', content: 'explorer says hi' }], { trigger: FE_UPLOAD_TRIGGER });

        await expect.poll(() => listKeys(s3), { timeout: 10_000 })
            .toEqual(['docs/hello.txt', 'docs/readme.txt']);
        expect(await getObjectBody(s3, 'docs/hello.txt')).toBe('explorer says hi');
        // And the right pane reflects it without a manual refresh.
        await expect(extensionPage.locator(sel.feRow('hello.txt'))).toBeVisible();
    });

    test('creates a folder in the current folder and shows it in both panes', async ({ extensionPage, openSeededExplorerView, s3 }) => {
        await seedBucket(s3, ['docs/readme.txt']);
        await openSeededExplorerView();
        await extensionPage.locator(sel.feRow('docs')).dblclick();
        await expect(extensionPage.locator(sel.feRow('readme.txt'))).toBeVisible();

        await extensionPage.locator(`${sel.feActionCreateFolder} button`).click();
        // The target is stated beside the field, never typed into it: the field
        // holds the new folder's name only, and starts empty and focused.
        await expect(extensionPage.locator(sel.createFolderLocation))
            .toHaveText(`In: ${MINISTACK_DEFAULT_BUCKET}/docs/`);
        const nameInput = extensionPage.locator(sel.createFolderInput);
        await expect(nameInput).toHaveValue('');
        await expect(nameInput).toBeFocused();
        await nameInput.pressSequentially('reports');
        await extensionPage.locator(sel.createFolderSubmit).click();

        await expect(extensionPage.locator(sel.feRow('reports'))).toBeVisible();
        await expect.poll(() => listKeys(s3), { timeout: 10_000 })
            .toContain('docs/reports/');
    });

    test('deletes the selected file', async ({ extensionPage, openSeededExplorerView, s3 }) => {
        await seedBucket(s3, ['docs/keep.txt', 'docs/drop.txt']);
        await openSeededExplorerView();
        await extensionPage.locator(sel.feRow('docs')).dblclick();
        await expect(extensionPage.locator(sel.feRow('drop.txt'))).toBeVisible();

        await extensionPage.locator(sel.feRowCheckbox('drop.txt')).click();
        await extensionPage.locator(`${sel.feActionDelete} button`).click();
        await sendHeldDelete(extensionPage);

        await expect.poll(() => listKeys(s3), { timeout: 10_000 })
            .toEqual(['docs/keep.txt']);
        await expect(extensionPage.locator(sel.feRow('drop.txt'))).toHaveCount(0);
        await expect(extensionPage.locator(sel.feRow('keep.txt'))).toBeVisible();
    });

    // Defect 2: Delete was live with nothing selected, and the click died in a toast.
    test('enables Delete only once a row is selected', async ({ extensionPage, openSeededExplorerView, s3 }) => {
        await seedBucket(s3, ['docs/readme.txt']);
        await openSeededExplorerView();
        await expect(extensionPage.locator(sel.feRow('docs'))).toBeVisible();

        await expect.soft(extensionPage.locator(sel.feActionCreateFolder)).toBeVisible();
        await expect.soft(extensionPage.locator(`${sel.feActionDelete} button`)).toBeDisabled();

        await extensionPage.locator(sel.feRowCheckbox('docs')).click();

        await expect(extensionPage.locator(sel.selectionCountChip)).toHaveText('1 selected');
        await expect(extensionPage.locator(`${sel.feActionDelete} button`)).toBeEnabled();
    });
});

test.describe('Explorer view item menu (extension mode, MiniStack backend)', () => {
    test.beforeEach(async ({ s3 }) => {
        await clearBucket(s3);
    });

    test('opening an unselected row kebab preserves the checkbox selection', async ({ extensionPage, openSeededExplorerView, s3 }) => {
        await seedBucket(s3, ['docs/a.txt', 'docs/b.txt']);
        await openSeededExplorerView();
        await extensionPage.locator(sel.feRow('docs')).dblclick();

        await extensionPage.locator(sel.feRowCheckbox('a.txt')).click();
        await openFileRowKebab(extensionPage, 'b.txt');
        await extensionPage.keyboard.press('Escape');

        await extensionPage.locator(`${sel.feActionDelete} button`).click();
        await sendHeldDelete(extensionPage);

        await expect.poll(() => listKeys(s3), { timeout: 10_000 }).toEqual(['docs/b.txt']);
    });

    test('right-click opens the row\'s own menu in place of the browser\'s', async ({ extensionPage, openSeededExplorerView, s3 }) => {
        await seedBucket(s3, ['docs/readme.txt']);
        await openSeededExplorerView();

        await extensionPage.locator(sel.feRow('docs')).click({ button: 'right' });

        await expect(extensionPage.getByRole('menuitem', { name: 'Create folder' })).toBeVisible();
        await expect(extensionPage.getByRole('menuitem', { name: 'Properties', exact: true })).toHaveCount(0);
    });

    test('a menu opened on a selected row acts on the whole selection', async ({ extensionPage, openSeededExplorerView, s3 }) => {
        await seedBucket(s3, ['docs/a.txt', 'docs/b.txt', 'docs/c.txt']);
        await openSeededExplorerView();
        await extensionPage.locator(sel.feRow('docs')).dblclick();

        await extensionPage.locator(sel.feRowCheckbox('a.txt')).click();
        await extensionPage.locator(sel.feRowCheckbox('b.txt')).click();
        await extensionPage.locator(sel.feRow('b.txt')).click({ button: 'right' });

        await expect.soft(extensionPage.getByRole('menuitem', { name: 'Rename' })).toHaveCount(0);
        await extensionPage.getByRole('menuitem', { name: 'Delete 2 items' }).click();
        await extensionPage.locator(sel.deleteConfirmAccept).click();
        await sendHeldDelete(extensionPage);

        await expect.poll(() => listKeys(s3), { timeout: 10_000 }).toEqual(['docs/c.txt']);
    });

    test('right-click opens the tree-table row menu on the first try', async ({ extensionPage, openSeededExplorerView, s3 }) => {
        await seedBucket(s3, ['docs/readme.txt', 'notes.txt']);
        await openSeededExplorerView();
        await extensionPage.locator(sel.explorerViewOptionTreeTable).click();

        await extensionPage.locator(explorerRowByPath('notes.txt')).click({ button: 'right' });

        await expect(extensionPage.getByRole('menuitem', { name: 'Rename' })).toBeVisible();
    });

    test('a touch long press reveals and focuses the row kebab', async ({ extensionPage, openSeededExplorerView, s3 }) => {
        await seedBucket(s3, ['touch.txt']);
        await openSeededExplorerView();
        const row = extensionPage.locator(sel.feRow('touch.txt'));
        const kebab = extensionPage.locator(sel.feRowMenu('touch.txt'));

        await row.dispatchEvent('pointerdown', {
            pointerType: 'touch', pointerId: 9, button: 0, clientX: 20, clientY: 20,
        });

        await expect(row).toHaveClass(/row-action-revealed/, { timeout: 1_000 });
        await expect(kebab).toBeFocused();
        await expect(kebab).toHaveCSS('opacity', '1');
        await row.dispatchEvent('pointerup', { pointerType: 'touch', pointerId: 9 });
    });
});

test.describe('Explorer view drag and drop (extension mode, MiniStack backend)', () => {
    test.beforeEach(async ({ s3 }) => {
        await clearBucket(s3);
    });

    test('dropping OS files on a folder row uploads into that folder', async ({ extensionPage, openSeededExplorerView, s3 }) => {
        await seedBucket(s3, ['target/.keep']);
        await openSeededExplorerView();

        await dropFilesOnRow(extensionPage, sel.feRow('target'), [
            { name: 'dropped.txt', content: 'onto a folder' },
        ]);

        await expect.poll(() => listKeys(s3), { timeout: 10_000 })
            .toEqual(['target/.keep', 'target/dropped.txt']);
        expect(await getObjectBody(s3, 'target/dropped.txt')).toBe('onto a folder');
    });

    // A file row is not a destination in its own right: the drop belongs in the
    // folder that file lives in, which is the one on screen.
    test('dropping OS files on a file row uploads into the current folder', async ({ extensionPage, openSeededExplorerView, s3 }) => {
        await seedBucket(s3, ['docs/readme.txt']);
        await openSeededExplorerView();
        await extensionPage.locator(sel.feRow('docs')).dblclick();
        await expect(extensionPage.locator(sel.feRow('readme.txt'))).toBeVisible();

        await dropFilesOnRow(extensionPage, sel.feRow('readme.txt'), [
            { name: 'sibling.txt', content: 'beside it' },
        ]);

        await expect.poll(() => listKeys(s3), { timeout: 10_000 })
            .toEqual(['docs/readme.txt', 'docs/sibling.txt']);
    });

    test('dropping OS files on a folder-tree node uploads into that folder', async ({ extensionPage, openSeededExplorerView, s3 }) => {
        await seedBucket(s3, ['archive/.keep']);
        await openSeededExplorerView();

        await dropFilesOnRow(extensionPage, sel.feFolderNode('archive'), [
            { name: 'filed.txt', content: 'via the tree' },
        ]);

        await expect.poll(() => listKeys(s3), { timeout: 10_000 })
            .toEqual(['archive/.keep', 'archive/filed.txt']);
    });

    // The space under the last row is most of the pane, and it used to swallow every
    // drop silently — only rows were targets.
    test('dropping OS files below the rows uploads into the folder on screen', async ({ extensionPage, openSeededExplorerView, s3 }) => {
        await seedBucket(s3, ['docs/readme.txt']);
        await openSeededExplorerView();
        await extensionPage.locator(sel.feRow('docs')).dblclick();
        await expect(extensionPage.locator(sel.feRow('readme.txt'))).toBeVisible();

        // The element the drop is dispatched at has to own visible space below the last
        // row; without this the test would prove only that drag events bubble.
        const gap = await extensionPage.locator(sel.feFileListSurface).evaluate(el => {
            const rows = el.querySelectorAll('tr[data-testid^="file-row-"]');
            const last = rows[rows.length - 1] as HTMLElement;
            return el.getBoundingClientRect().bottom - last.getBoundingClientRect().bottom;
        });
        expect(gap, 'no empty space below the rows to drop into').toBeGreaterThan(20);

        await dropFilesOnRow(extensionPage, sel.feFileListSurface, [
            { name: 'below.txt', content: 'dropped in the gap' },
        ]);

        await expect.poll(() => listKeys(s3), { timeout: 10_000 })
            .toEqual(['docs/below.txt', 'docs/readme.txt']);
    });

    test('dragging a folder-tree node below the rows moves it into the folder on screen', async ({ extensionPage, openSeededExplorerView, s3 }) => {
        await seedBucket(s3, ['moveme/inside.txt', 'target/keep.txt']);
        await openSeededExplorerView();
        await extensionPage.locator(sel.feRow('target')).dblclick();
        await expect(extensionPage.locator(sel.feRow('keep.txt'))).toBeVisible();

        await dragRowToRow(extensionPage, sel.feFolderNode('moveme'), sel.feFileListSurface);

        await expect.poll(() => listKeys(s3), { timeout: 10_000 })
            .toEqual(['target/keep.txt', 'target/moveme/inside.txt']);
    });

    test('dragging a file onto a folder-tree node moves it', async ({ extensionPage, openSeededExplorerView, s3 }) => {
        await seedBucket(s3, ['moveme.txt', 'archive/.keep']);
        await openSeededExplorerView();

        await dragRowToRow(extensionPage, sel.feRow('moveme.txt'), sel.feFolderNode('archive'));

        await expect.poll(() => listKeys(s3), { timeout: 10_000 })
            .toEqual(['archive/.keep', 'archive/moveme.txt']);
    });

    // Guards the self-drop fix: a file row's drop target is its CONTAINING folder,
    // so comparing the dragged key to that target misses the self-drop and S3
    // executes the move as copy-then-delete, losing the object.
    test('dragging a file onto itself is a no-op', async ({ extensionPage, openSeededExplorerView, s3 }) => {
        await seedBucket(s3, ['docs/stay.txt', 'docs/sub/.placeholder']);
        await openSeededExplorerView();
        await extensionPage.locator(sel.feRow('docs')).dblclick();
        await expect(extensionPage.locator(sel.feRow('stay.txt'))).toBeVisible();

        // Refused: the target resolves to 'docs/', where the file already is.
        await dragRowToRow(extensionPage, sel.feRow('stay.txt'), sel.feRow('stay.txt'));

        // The barrier that makes the refusal provable. A fixed sleep then asserting
        // absence passes just as well when the drag did nothing at all. This second
        // drop must have a visible effect, and it can only run if the first left
        // stay.txt alone.
        await dragRowToRow(extensionPage, sel.feRow('stay.txt'), sel.feRow('sub'));

        await expect.poll(() => listKeys(s3), { timeout: 10_000 })
            .toEqual(['docs/sub/.placeholder', 'docs/sub/stay.txt']);
    });
});

// Both tests below hold their view to these same three colours, so a divergence
// between the views is what fails. Exact match is safe: `transition: box-shadow` sits
// on `tr` and on the toggler, never on a `td`, so a cell is never read mid-interpolation.
const SELECTED_BAR = 'rgb(79, 70, 229) 2px 0px 0px 0px inset';   // --primary-color
const SELECTED_FILL = 'rgb(238, 242, 255)';                       // --highlight-bg
const SELECTED_TEXT = 'rgb(67, 56, 202)';                         // --highlight-text-color

const SELECTED_CLASS = /(^|\s)is-selected(\s|$)/;

// The themes paint the row fill on different elements; everything else must match.
async function paintOf(row: Locator, fillFrom: 'row' | 'cell') {
    return row.evaluate((el, from) => {
        const cell = el.querySelector('td')!;
        return {
            bar: getComputedStyle(cell).boxShadow,
            fill: getComputedStyle(from === 'row' ? el : cell).backgroundColor,
            text: getComputedStyle(cell).color,
        };
    }, fillFrom);
}

function expectSelectedPaint(paint: { bar: string; fill: string; text: string }): void {
    expect.soft(paint.bar, 'the leading accent bar').toBe(SELECTED_BAR);
    expect.soft(paint.fill, 'the row fill').toBe(SELECTED_FILL);
    expect.soft(paint.text, 'the row text colour').toBe(SELECTED_TEXT);
}

test.describe('A selection is visible in both views', () => {
    test.beforeEach(async ({ s3 }) => {
        await clearBucket(s3);
    });

    test('[two-pane] tints the ticked rows and counts them', async ({ extensionPage, openSeededExplorerView, s3 }) => {
        await seedBucket(s3, ['one.txt', 'two.txt', 'three.txt']);
        await openSeededExplorerView();
        await expect(extensionPage.locator(sel.feRow('one.txt'))).toBeVisible();

        await extensionPage.locator(sel.feRowCheckbox('one.txt')).click();
        await extensionPage.locator(sel.feRowCheckbox('two.txt')).click();

        await expect(extensionPage.locator(sel.selectionCountChip)).toHaveText('2 selected');
        await expect(extensionPage.locator(sel.selectionCountChip)).toBeVisible();
        await expect(extensionPage.locator(sel.explorerStatusStrip).locator(sel.selectionCountChip)).toBeVisible();
        await expect(extensionPage.locator('.p-toolbar').locator(sel.selectionCountChip)).toHaveCount(0);
        await expect(extensionPage.locator(sel.feRow('one.txt'))).toHaveClass(SELECTED_CLASS);
        await expect(extensionPage.locator(sel.feRow('three.txt'))).not.toHaveClass(SELECTED_CLASS);

        expectSelectedPaint(await paintOf(extensionPage.locator(sel.feRow('one.txt')), 'cell'));
    });

    test('[tree-table] tints the ticked rows the same way', async ({ extensionPage, openSeeded, s3 }) => {
        await seedBucket(s3, ['one.txt', 'two.txt']);
        await openSeeded();
        await expect(extensionPage.locator(explorerRowByPath('one.txt'))).toBeVisible({ timeout: 15_000 });

        await extensionPage.locator(explorerRowCheckboxByPath('one.txt')).click();

        await expect(extensionPage.locator(sel.selectionCountChip)).toHaveText('1 selected');
        await expect(extensionPage.locator(sel.explorerStatusStrip).locator(sel.selectionCountChip)).toBeVisible();
        // This view's theme paints the fill on the row, not on the cell.
        expectSelectedPaint(await paintOf(extensionPage.locator(explorerRowByPath('one.txt')), 'row'));
    });
});
