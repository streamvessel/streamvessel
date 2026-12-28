import { type Locator, type Page, expect } from '@playwright/test';
import { SELECTED_TREE_ROW, sel, rowByName, explorerRowByPath, explorerRowMenuByPath } from './selectors';
import { createConnection } from './connection-dialog';
import { getConnectionIdByName } from './extension-storage';

// Saves a MiniStack connection via the connection-dialog helper, then clicks
// the row's open link and waits for the explorer tree to render. Returns the
// saved connection's id.
export async function saveAndOpenConnection(page: Page, name: string): Promise<string> {
    const saved = await createConnection(page, { name });
    const connectionId = await getConnectionIdByName(page.context(), saved);
    await page.locator(`${rowByName(saved)} ${sel.connectionRowOpen}`).click();
    // The default bucket auto-selects via the bucket-selector; wait for the explorer tree.
    await expect(page.locator(sel.explorerTree)).toBeVisible();
    return connectionId;
}

/**
 * Pick an option from one of the bucket-selector dropdowns (0 = connection, 1 = bucket).
 *
 * The two panel-count assertions are load-bearing: PrimeNG keeps a panel alive through
 * its close animation, so an unscoped option locator can match two panels at once.
 * Drives the tree-table's inline dropdowns; the Explorer view's chip goes through `pickStorage`.
 */
export async function pickFromBucketSelector(
    page: Page, dropdownIndex: number, option: string,
): Promise<void> {
    const dropdowns = page.locator(sel.bucketSelectorDropdown);
    const dropdown = dropdowns.nth(dropdownIndex);
    await awaitListed(dropdown);

    const panel = page.locator(sel.dropdownPanel);
    await expect(panel).toHaveCount(0);

    await dropdown.click();
    await expect(panel).toHaveCount(1);

    const item = panel.getByRole('option', { name: option, exact: true });
    await expect(item).toBeVisible({ timeout: 10_000 });
    await item.click();
}

/**
 * A selector dropdown shows a spinner and refuses to open while its list is on its way.
 * Visible first: on a dropdown not yet rendered the spinner count is 0 for the wrong reason.
 */
async function awaitListed(dropdown: Locator): Promise<void> {
    await expect(dropdown).toBeVisible({ timeout: 15_000 });
    await expect(dropdown.locator(sel.dropdownLoadingIcon)).toHaveCount(0, { timeout: 15_000 });
}

/**
 * Pick storage from a pane's compact chip in the Explorer view.
 *
 * Picking a bucket closes the dialog, and so does picking a connection that turns out to
 * be scoped. Picking an unscoped connection leaves it open so the bucket list is
 * reachable — say so with `dismiss` and the helper closes it.
 */
export async function pickStorage(
    page: Page, pane: Locator,
    choice: { connection?: string; bucket?: string; dismiss?: boolean },
): Promise<void> {
    const chip = pane.locator(sel.storageChip);
    await expect(chip).toBeVisible({ timeout: 15_000 });
    await chip.click();

    const dialog = page.locator(sel.storagePickerDialog);
    await expect(dialog).toBeVisible({ timeout: 15_000 });

    if (choice.connection) {
        await pickInDialog(page, dialog, 0, choice.connection);
    }
    if (choice.bucket) {
        await pickInDialog(page, dialog, 1, choice.bucket);
    }
    if (choice.dismiss) {
        await dialog.locator('.p-dialog-close-button').first().click();
    }
    await expect(dialog).toBeHidden({ timeout: 10_000 });
}

async function pickInDialog(
    page: Page, dialog: Locator, dropdownIndex: number, option: string,
): Promise<void> {
    const panel = page.locator(sel.dropdownPanel);
    await expect(panel).toHaveCount(0);

    const dropdown = dialog.locator(sel.bucketSelectorDropdown).nth(dropdownIndex);
    await awaitListed(dropdown);
    await dropdown.click();
    await expect(panel).toHaveCount(1);

    const item = panel.getByRole('option', { name: option, exact: true });
    await expect(item).toBeVisible({ timeout: 10_000 });
    await item.click();
    await expect(panel).toHaveCount(0);
}

// Switch the shell from the tree-table to the two-pane Explorer view.
export async function openExplorerView(page: Page): Promise<void> {
    const toggle = page.locator(sel.explorerViewToggle);
    await expect(toggle).toBeVisible({ timeout: 10_000 });
    // Icon-only toggle: the "Explorer" text was dropped for tooltip-only labels,
    // so the option is targeted by its data-testid instead.
    await toggle.locator(sel.explorerViewOptionExplorer).click();
    await expect(page.locator(sel.feFileList)).toBeVisible({ timeout: 10_000 });
}

export async function expandFolder(page: Page, path: string): Promise<void> {
    const row = page.locator(explorerRowByPath(path));
    await row.locator('app-tree-row-toggler').click();
}

// Force a full document load at the BARE explorer route (no :connectionId).
// Two steps are required: a goto that changes only the hash fragment is a
// same-document navigation — the document does not reload and the in-memory
// S3StateService snapshot survives — so goto moves the URL to the bare route
// and reload() then re-boots the app there. Only on the bare route does the
// bucket-selector consult the persisted connection pointer instead of the
// route param.
export async function reloadAtBareExplorerRoute(page: Page, extensionId: string): Promise<void> {
    await page.goto(`chrome-extension://${extensionId}/index.html#/s3-explorer`);
    await page.reload();
}

/**
 * Open a tree-table row's kebab menu and click one item.
 *
 * The leading and trailing `.p-tieredmenu-overlay` count assertions are load-bearing: a
 * PrimeNG popup menu stays in the DOM through its close animation, so a second open
 * without waiting matches both menus. The failure reproduces on CI and never locally.
 *
 * dispatchEvent('click') rather than .click(): openSeeded waits only for the tree
 * container, not for this row's listing + virtual-scroll layout, and dispatchEvent
 * needs only "attached" — hence the explicit toBeVisible on the row first.
 */
export async function openRowMenu(page: Page, rowPath: string, label: string): Promise<void> {
    await expect(page.locator('.p-tieredmenu-overlay')).toHaveCount(0);
    await expect(page.locator(explorerRowByPath(rowPath))).toBeVisible({ timeout: 15_000 });
    await page.locator(explorerRowMenuByPath(rowPath)).dispatchEvent('click');

    const item = menuItem(page, label);
    await expect(item).toBeVisible();
    await item.click();
    await expect(page.locator('.p-tieredmenu-overlay')).toHaveCount(0);
}

/**
 * An item of the open menu, by its label. PrimeNG tiered-menu items render as .p-tieredmenu-item-link anchors,
 * not role=menuitem, and the anchor also holds the item's keyboard shortcut.
 */
export function menuItem(page: Page, label: string): Locator {
    return page.locator(sel.menuItems)
        .filter({ has: page.locator('.p-tieredmenu-item-label').and(page.getByText(label, { exact: true })) });
}

/** Reveals and opens the two-pane listing's hover action, in `scope` (one pane) or the page. */
export async function openFileRowKebab(page: Page, name: string, scope: Page | Locator = page): Promise<void> {
    await expect(page.locator('.p-tieredmenu-overlay')).toHaveCount(0);
    const row = scope.locator(sel.feRow(name));
    const kebab = scope.locator(sel.feRowMenu(name));
    await expect(row).toBeVisible({ timeout: 15_000 });
    await row.hover();
    await expect(kebab).toHaveCSS('opacity', '1');
    await kebab.click();
}

/** Reveals and opens a folder-tree node's hover action. */
export async function openFolderNodeKebab(page: Page, prefix: string): Promise<void> {
    await expect(page.locator('.p-tieredmenu-overlay')).toHaveCount(0);
    const node = page.locator(sel.feFolderNode(prefix));
    const kebab = page.locator(sel.feFolderMenu(prefix));
    await expect(node).toBeVisible({ timeout: 15_000 });
    await node.hover();
    await expect(kebab).toHaveCSS('opacity', '1');
    await kebab.click();
}

// A row can be visible before the tree-table's scroller has laid out, which leaves
// geometry assertions measuring nothing.
export async function awaitTreeTableRows(page: Page): Promise<void> {
    await expect(page.locator('app-s3-explorer .p-treetable-tbody tr').first())
        .toBeVisible({ timeout: 15_000 });
}

/**
 * Presses the mouse on the middle of `handle` and moves it by (dx, dy) before releasing. PrimeNG
 * follows a drag or a resize through the moves between press and release, so the move takes real
 * intermediate steps: one jump from press to release moves or resizes nothing.
 */
export async function dragBy(page: Page, handle: Locator, dx: number, dy: number, steps = 10): Promise<void> {
    const box = await handle.boundingBox();
    if (!box) throw new Error('nothing to drag: the handle has no box');
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps });
    await page.mouse.up();
}

// PrimeNG reads its resize helper's offset on mouseup, which dragBy's steps make it see.
export async function dragColumnResizer(page: Page, headerSelector: string, dx: number): Promise<void> {
    // PrimeNG 21 fades a table's loading mask out after the rows arrive, and while it fades it
    // still covers the header: a press there lands on the mask.
    await expect(page.locator(sel.loadingMasks)).toHaveCount(0);
    // PrimeNG 21's tree-table still gives its handle the old name, .p-column-resizer.
    const resizer = page.locator(`${headerSelector} :is(.p-datatable-column-resizer, .p-column-resizer)`);
    if (!await resizer.boundingBox()) throw new Error(`no resize handle on ${headerSelector}`);
    await dragBy(page, resizer, dx, 0);
    // The width rewrite lands a frame after mouseup.
    // eslint-disable-next-line playwright/no-wait-for-timeout -- deliberate frame wait; there is no event to await
    await page.waitForTimeout(200);
}

// Tick a tree-table row via its checkbox, which adds it to the selection; a plain
// row click would select that row alone.
//
// hasText matches any cell and is a prefix match, so this would pick file1.txt
// for a 'file1' query and match file10.txt too. No current seed collides;
// explorerRowCheckboxByPath is the exact-path alternative if one ever does.
export async function selectTreeTableRow(page: Page, fileName: string): Promise<void> {
    const row = page.locator('app-s3-explorer .p-treetable-tbody tr')
        .filter({ hasText: fileName }).first();
    await expect(row).toBeVisible({ timeout: 5_000 });
    await row.locator('.p-checkbox-input').click();
    await expect(row).toHaveClass(SELECTED_TREE_ROW);
}

/**
 * Open the tree-table toolbar's bucket dropdown (the second of its two), once its list is in.
 * `create` goes on to the "New bucket" footer and waits for the dialog.
 */
export async function openBucketDropdown(page: Page, create = false): Promise<void> {
    const dropdown = page.locator(sel.bucketSelectorDropdown).nth(1);
    await awaitListed(dropdown);
    await dropdown.click();
    await expect(page.locator(sel.dropdownPanel)).toHaveCount(1);
    if (create) {
        await page.locator(sel.dropdownPanel).locator(sel.createBucket).click();
        await expect(page.locator(sel.createBucketName)).toBeVisible();
    }
}

/**
 * Sends a delete held for its five-second Undo now, as the bar's Dismiss does. A dispatched
 * click, so focus stays where the test put it. A selection holding a folder has no Undo: it
 * runs under a dialog, which this waits out and closes.
 */
export async function sendHeldDelete(page: Page): Promise<void> {
    const dismiss = page.locator(sel.undoDismiss);
    const folderDialog = page.locator(sel.folderDeleteDialog);
    await expect(dismiss.or(folderDialog).first()).toBeVisible();
    if (await dismiss.isVisible()) {
        await dismiss.dispatchEvent('click');
        return;
    }
    await page.locator(sel.folderDeleteClose).click({ timeout: 30_000 });
}
