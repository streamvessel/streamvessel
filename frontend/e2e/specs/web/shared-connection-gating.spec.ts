import { test, expect, type MockS3Object, type WebMockBackend } from '../../fixtures/web';
import { sel, explorerRowByPath, explorerRowCheckboxByPath } from '../../helpers/selectors';

test('a READ recipient gets the write actions greyed, with a reason', async ({ page, mockBackend }) => {
    mockBackend.seedSharedConnection({
        connectionId: 'c2', connectionName: 'Marketing assets',
        owned: false, ownerEmail: 'anna@acme.io', permission: 'READ', bucketPath: 'media/marketing/',
        scopes: [{ shareId: 's1', bucket: 'media', keyPrefix: 'marketing/', permission: 'READ' }],
    });
    mockBackend.setBuckets('c2', ['media']);
    mockBackend.seedListing('c2', 'media', 'marketing/', [
        { bucket: 'media', key: 'marketing/brief.pdf', size: 12, lastModified: '2026-08-26T10:00:00Z' },
    ]);

    await page.goto('/s3-explorer/c2');
    // Hard, not soft: everything below dereferences a rendered toolbar.
    await expect(page.getByTestId('action-refresh')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('explorer-row-brief.pdf')).toBeVisible();

    // Without a selection the two row-scoped buttons are greyed at every access level,
    // so the assertions below would hold with canDelete deleted.
    await page.locator(explorerRowCheckboxByPath('brief.pdf')).click();
    await expect(page.getByTestId('explorer-selection-count')).toHaveText('1 selected');

    // Greyed, not hidden: a control the recipient cannot use still has to say why.
    // The tree-table's upload control is `explorer-upload-btn` (upload-button.component.html:1),
    // NOT `action-upload` — that one lives inside app-explorer-actions behind `upload.observed`,
    // and this view never binds (upload), so asserting on it would pass at every access level.
    await expect.soft(page.getByTestId('explorer-upload-btn').locator('button')).toBeDisabled();
    await expect.soft(page.getByTestId('action-create-folder').locator('button')).toBeDisabled();
    await expect.soft(page.getByTestId('action-delete').locator('button')).toBeDisabled();
    await expect.soft(page.getByTestId('action-cut').locator('button')).toBeDisabled();
    await expect.soft(page.getByTestId('deny-tooltip').first())
        .toHaveAttribute('data-deny', /read only access/i);
});

/**
 * A connection whose maximum is FULL holding two folders at different levels — the shape this spec is
 * about. Both spellings of each folder key are seeded: both views now list by folder id
 * ('invoices/'), but restoring saved expanded folders still asks by the joined display path
 * ('invoices'). A real backend answers either.
 */
function seedSplitLevelConnection(mockBackend: WebMockBackend, connectionId: string): void {
    mockBackend.seedSharedConnection({
        connectionId, connectionName: 'Agency drive',
        owned: false, ownerEmail: 'anna@acme.io', permission: 'FULL',
        // Display only — every access decision below comes from the stamped listing rows.
        scopes: [
            { shareId: 's1', bucket: 'media', keyPrefix: 'designs/', permission: 'FULL' },
            { shareId: 's2', bucket: 'media', keyPrefix: 'invoices/', permission: 'READ' },
        ],
    });
    mockBackend.setBuckets(connectionId, ['media']);
    // A key ending in '/' is the folder's own marker row, and the only place its level arrives.
    mockBackend.seedListing(connectionId, 'media', '', [
        { bucket: 'media', key: 'designs/', size: 0, lastModified: '2026-08-26T10:00:00Z', permission: 'FULL' },
        { bucket: 'media', key: 'invoices/', size: 0, lastModified: '2026-08-26T10:00:00Z', permission: 'READ' },
    ]);
    const contents: Record<string, MockS3Object[]> = {
        designs: [{ bucket: 'media', key: 'designs/logo.png', size: 12, lastModified: '2026-08-26T10:00:00Z', permission: 'FULL' }],
        invoices: [{ bucket: 'media', key: 'invoices/march.pdf', size: 12, lastModified: '2026-08-26T10:00:00Z', permission: 'READ' }],
    };
    for (const [folder, objects] of Object.entries(contents)) {
        mockBackend.seedListing(connectionId, 'media', folder, objects);
        mockBackend.seedListing(connectionId, 'media', `${folder}/`, objects);
    }
}

// The connection maximum is FULL, so a gate that reads the connection rather than the place
// it acts on offers Delete inside invoices/ and then takes a 403 from the backend.
//
// This drives the TREE-TABLE, which the web fixture pins, so what it proves is the
// SELECTION's own level gating the toolbar — not the two-pane pane state.
test('the level stamped on a row gates delete, not the connection maximum', async ({ page, mockBackend }) => {
    seedSplitLevelConnection(mockBackend, 'c3');

    await page.goto('/s3-explorer/c3');
    // Hard, not soft: everything below dereferences a rendered toolbar and rendered rows.
    await expect(page.getByTestId('action-refresh')).toBeVisible({ timeout: 10_000 });
    for (const folder of ['designs', 'invoices']) {
        await expect(page.locator(explorerRowByPath(folder))).toBeVisible();
        await page.locator(`${explorerRowByPath(folder)} app-tree-row-toggler`).click();
    }
    await expect(page.locator(explorerRowByPath('invoices/march.pdf'))).toBeVisible();
    await expect(page.locator(explorerRowByPath('designs/logo.png'))).toBeVisible();

    const deleteButton = page.getByTestId('action-delete').locator('button');
    const denyOnDelete = page.getByTestId('deny-tooltip')
        .filter({ has: page.getByTestId('action-delete') });

    await page.locator(explorerRowCheckboxByPath('invoices/march.pdf')).click();
    await expect(page.getByTestId('explorer-selection-count')).toHaveText('1 selected');
    await expect.soft(deleteButton).toBeDisabled();
    await expect.soft(denyOnDelete).toHaveAttribute('data-deny', /read only access/i);

    // Untick first: the weakest level across the selection gates the batch, so leaving the READ
    // row ticked would keep Delete off whatever designs/ holds.
    await page.locator(explorerRowCheckboxByPath('invoices/march.pdf')).click();
    await page.locator(explorerRowCheckboxByPath('designs/logo.png')).click();
    await expect(page.getByTestId('explorer-selection-count')).toHaveText('1 selected');
    await expect.soft(deleteButton).toBeEnabled();

    // Add the READ row back. Upload / New folder / Paste target the folder the FIRST selected
    // row sits in — designs/, which permits a write — so only the selection-scoped controls
    // may go off, and the reason on Delete must name the selection rather than designs/.
    await page.locator(explorerRowCheckboxByPath('invoices/march.pdf')).click();
    await expect(page.getByTestId('explorer-selection-count')).toHaveText('2 selected');
    await expect.soft(deleteButton).toBeDisabled();
    await expect.soft(denyOnDelete).toHaveAttribute('data-deny', /the selected items/i);
    await expect.soft(page.getByTestId('action-create-folder').locator('button')).toBeEnabled();
    await expect.soft(page.getByTestId('explorer-upload-btn').locator('button')).toBeEnabled();
});

// The other half. The two-pane Explorer has a current folder, so New folder is gated on
// the LOCATION rather than on a selection — a different resolution path from the test above.
test('the folder on screen gates the Explorer view, not the connection maximum', async ({ page, mockBackend }) => {
    seedSplitLevelConnection(mockBackend, 'c4');

    await page.goto('/s3-explorer/c4');
    const toggle = page.locator(sel.explorerViewToggle);
    await expect(toggle).toBeVisible({ timeout: 10_000 });
    await toggle.locator(sel.explorerViewOptionExplorer).click();
    await expect(page.locator(sel.feFileList)).toBeVisible({ timeout: 10_000 });

    // The p-splitter panel swallows pointer events, so open a folder by dispatching the
    // dblclick in-page rather than hit-testing it (see e2e/specs/web/explorer.spec.ts).
    const openFolder = async (name: string) => {
        const row = page.locator(sel.feRow(name));
        await expect(row).toBeVisible({ timeout: 10_000 });
        await row.evaluate((el: HTMLElement) =>
            el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true })));
    };

    const createFolder = page.locator(sel.feActionCreateFolder).locator('button');
    const denyOnCreate = page.getByTestId('deny-tooltip')
        .filter({ has: page.locator(sel.feActionCreateFolder) });

    await openFolder('invoices');
    // Hard: proves the listing for this folder actually resolved, so the reading below is
    // taken in invoices/ rather than on a stale or empty pane.
    await expect(page.locator(sel.feRow('march.pdf'))).toBeVisible({ timeout: 10_000 });
    await expect.soft(createFolder).toBeDisabled();
    await expect.soft(denyOnCreate).toHaveAttribute('data-deny', /read only access/i);

    // Back to the root, then into the FULL folder — a second subfolder, so this rules out
    // "any subfolder reads as read-only" rather than only "the root is writable".
    await page.locator(`${sel.feBreadcrumb} a`).first().click();
    await openFolder('designs');
    await expect(page.locator(sel.feRow('logo.png'))).toBeVisible({ timeout: 10_000 });
    await expect.soft(createFolder).toBeEnabled();
});

// The other gap: the test above navigates by CLICKING, which only exercises
// folder-tree's selectFolder output. A reload re-mounts the tree and resolves the
// folder through reveal()/folderResolved instead — the route a page reload, deep
// link, Back/Forward, or pane restore all take. With folderResolved deleted this
// test fails while the click-driven test above still passes.
test('a reload keeps the folder\'s level, not just a click landing on it', async ({ page, mockBackend }) => {
    seedSplitLevelConnection(mockBackend, 'c5');

    await page.goto('/s3-explorer/c5');
    const toggle = page.locator(sel.explorerViewToggle);
    await expect(toggle).toBeVisible({ timeout: 10_000 });
    await toggle.locator(sel.explorerViewOptionExplorer).click();
    await expect(page.locator(sel.feFileList)).toBeVisible({ timeout: 10_000 });

    const openFolder = async (name: string) => {
        const row = page.locator(sel.feRow(name));
        await expect(row).toBeVisible({ timeout: 10_000 });
        await row.evaluate((el: HTMLElement) =>
            el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true })));
    };

    const createFolder = page.locator(sel.feActionCreateFolder).locator('button');
    const denyOnCreate = page.getByTestId('deny-tooltip')
        .filter({ has: page.locator(sel.feActionCreateFolder) });

    await openFolder('invoices');
    await expect(page.locator(sel.feRow('march.pdf'))).toBeVisible({ timeout: 10_000 });
    await expect.soft(createFolder).toBeDisabled();

    // The folder tree, the pane's ?path record and history.state all re-hydrate from
    // scratch here — nothing about this reload is a click.
    await page.reload();
    await expect(page.locator(sel.feFileList)).toBeVisible({ timeout: 10_000 });
    // Hard: proves the reload landed back in invoices/ rather than the bucket root,
    // which the soft reads below assume.
    await expect(page.locator(sel.feRow('march.pdf'))).toBeVisible({ timeout: 10_000 });
    await expect.soft(createFolder).toBeDisabled();
    await expect.soft(denyOnCreate).toHaveAttribute('data-deny', /read only access/i);

    // Prove the reading is about invoices/, not "everything is disabled after a reload".
    await page.locator(`${sel.feBreadcrumb} a`).first().click();
    await openFolder('designs');
    await expect(page.locator(sel.feRow('logo.png'))).toBeVisible({ timeout: 10_000 });
    await expect.soft(createFolder).toBeEnabled();
});

// A folder shared as Upload only opens empty, and the empty state offers it as a place to drop files
// rather than calling it an empty folder: the recipient cannot see what is already there.
test('an Upload only recipient is offered a place to add files, not an empty folder', async ({ page, mockBackend }) => {
    mockBackend.seedSharedConnection({
        connectionId: 'c5', connectionName: 'Client uploads',
        owned: false, ownerEmail: 'anna@acme.io', permission: 'WRITE_ONLY', bucketPath: 'media/drop/',
        scopes: [{ shareId: 's1', bucket: 'media', keyPrefix: 'drop/', permission: 'WRITE_ONLY' }],
    });
    mockBackend.setBuckets('c5', ['media']);
    // The backend answers only the folder's own row, which carries its level.
    const own = [{ bucket: 'media', key: 'drop/', size: 0, lastModified: '2026-08-26T10:00:00Z', permission: 'WRITE_ONLY' as const }];
    mockBackend.seedListing('c5', 'media', 'drop/', own);
    mockBackend.seedListing('c5', 'media', 'drop', own);

    await page.goto('/s3-explorer/c5');
    await expect(page.getByTestId('explorer-write-only-title')).toHaveText('Upload files to drop', { timeout: 10_000 });
    await expect.soft(page.getByTestId('explorer-write-only-detail')).toContainText('Files you add go to anna@acme.io.');
    await expect.soft(page.getByTestId('explorer-empty-title')).toHaveCount(0);
    await expect.soft(page.getByTestId('explorer-write-only-upload').locator('button')).toBeEnabled();
    await expect.soft(page.getByTestId('explorer-upload-btn').locator('button')).toBeEnabled();
    // What reads, changes or shares can never work here, so the toolbar leaves it out.
    for (const id of ['action-search', 'action-refresh', 'action-create-folder', 'action-share']) {
        await expect.soft(page.getByTestId(id), id).toHaveCount(0);
    }
});
