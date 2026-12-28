import { test, expect } from '../fixtures/extension';
import { SELECTED_TREE_ROW, sel, rowByName, explorerRowByPath, searchResultRow } from '../helpers/selectors';
import {
    clickTestConnection,
    fillBucketPath,
    fillConnectionForm,
    openNewConnectionDialog,
    validMinistackValues,
    expectScopedTestPositive,
} from '../helpers/connection-dialog';
import { MINISTACK_DEFAULT_BUCKET } from '../fixtures/ministack';
import { clearBucket, listKeys, seedBucket } from '../helpers/s3';
import { dropFilesOnRow } from '../helpers/dnd';
import { openFileRowKebab, sendHeldDelete } from '../helpers/explorer';
import { openSearch, runQuery } from '../helpers/bucket-search';

const SCOPED_PREFIX = 'team/';
const SCOPED_OBJECT = 'team/file.txt';
const BUCKET_PATH = `${MINISTACK_DEFAULT_BUCKET}/${SCOPED_PREFIX}`;
const CONNECTION_NAME = 'scoped-conn';

test.describe('@scoped Scoped connection happy path (extension mode, MiniStack backend)', () => {
    test.beforeEach(async ({ s3 }) => {
        await clearBucket(s3, MINISTACK_DEFAULT_BUCKET);
        // The report-* objects are for the search at the end: two in scope, and two outside
        // it that would surface only if the search escaped rootPrefix.
        await seedBucket(s3, [
            SCOPED_OBJECT,
            'team/report-alpha.txt',
            'team/sub/report-beta.txt',
            'outside/report-secret.txt',
            'report-toplevel.txt',
        ], MINISTACK_DEFAULT_BUCKET);
    });

    test('@scoped create, test, explore and search a scoped connection', async ({ extensionPage }) => {
        // ---- 1. Open dialog and fill base credentials ----
        await openNewConnectionDialog(extensionPage);
        await fillConnectionForm(extensionPage, validMinistackValues({ name: CONNECTION_NAME }));

        // ---- 2. Fill bucketPath in Advanced section ----
        await fillBucketPath(extensionPage, BUCKET_PATH);

        // ---- 3. Test connection → expect scoped result indicator ----
        await clickTestConnection(extensionPage);
        await expectScopedTestPositive(extensionPage);

        // ---- 4. Save → row appears with scope subtitle ----
        await extensionPage.locator(sel.saveButton).click();
        const row = extensionPage.locator(rowByName(CONNECTION_NAME));
        await expect(row).toBeVisible();

        // The scope subtitle shows s3://<bucket>/<prefix>
        const scopeEl = row.locator(sel.connectionRowScope);
        await expect(scopeEl).toBeVisible();
        await expect(scopeEl).toContainText(`s3://${BUCKET_PATH}`);

        // ---- 5. Open connection → explorer ----
        await extensionPage.locator(`${rowByName(CONNECTION_NAME)} ${sel.connectionRowOpen}`).click();
        await expect(extensionPage.locator(sel.explorerTree)).toBeVisible();

        // Bucket dropdown is HIDDEN; scoped label is visible instead.
        const bucketDropdown = extensionPage.locator('p-select[placeholder="Select bucket"]');
        await expect(bucketDropdown).toHaveCount(0);

        const scopedLabel = extensionPage.locator(sel.scopedBucketLabel);
        await expect(scopedLabel).toBeVisible();
        // Breadcrumb segments: bucket name + each prefix segment, separated by ›.
        // Full s3:// path lives in the pTooltip overlay, not the visible text.
        await expect(scopedLabel).toContainText(MINISTACK_DEFAULT_BUCKET);
        await expect(scopedLabel).toContainText('team');

        // ---- 6. file.txt is visible WITHOUT the team/ prefix ----
        // rootPrefix is stripped so the row key is 'file.txt', not 'team/file.txt'.
        const fileRow = extensionPage.locator(explorerRowByPath('file.txt'));
        await expect(fileRow).toBeVisible();

        // Verify 'team/file.txt' (un-stripped path) is NOT used as a row key.
        const unstrippedRow = extensionPage.locator(explorerRowByPath('team/file.txt'));
        await expect(unstrippedRow).toHaveCount(0);

        // ---- 7. Search stays within rootPrefix, and locate works ----
        await openSearch(extensionPage);
        await runQuery(extensionPage, 'report');

        // In-scope objects are found (the scan composes rootPrefix → 'team/').
        await expect(extensionPage.locator(searchResultRow('team/report-alpha.txt'))).toBeVisible();
        await expect.soft(extensionPage.locator(searchResultRow('team/sub/report-beta.txt'))).toBeVisible();
        await expect.soft(extensionPage.locator(searchResultRow('outside/report-secret.txt'))).toHaveCount(0);
        await expect.soft(extensionPage.locator(searchResultRow('report-toplevel.txt'))).toHaveCount(0);

        // Locate: clicking an in-scope result selects it in the (rootPrefix-stripped) tree.
        await extensionPage.locator(searchResultRow('team/report-alpha.txt')).click();
        await expect(extensionPage.locator(sel.searchDialog)).toBeHidden();
        // The row key has rootPrefix stripped, as in step 6.
        await expect(extensionPage.locator(explorerRowByPath('report-alpha.txt'))).toHaveClass(SELECTED_TREE_ROW);
    });
});

// A bucketPath stored without its trailing slash stripped 'invoices/2025/Q1/' to
// '/Q1/', whose leading empty component made the tree-table drop every object.
//
// Seeded straight into chrome.storage.local because the connection form normalizes on
// save — driving it would launder the very thing this guards. importConnections
// persists bucketPath verbatim, so this is the shape an imported connection has.
test.describe('@scoped Tree-table on a scope stored without its trailing slash', () => {
    test.beforeEach(async ({ s3 }) => {
        await clearBucket(s3, MINISTACK_DEFAULT_BUCKET);
        await seedBucket(s3, [
            'invoices/2025/Q1/invoice-001.pdf',
            'invoices/2025/Q2/invoice-011.pdf',
        ], MINISTACK_DEFAULT_BUCKET);
    });

    test("lists the scope's folders", async ({ extensionPage, openSeeded }) => {
        await openSeeded({
            connectionName: 'imported-scope',
            bucketPath: `${MINISTACK_DEFAULT_BUCKET}/invoices/2025`,
        });

        // Row keys are scope-relative: the scope root itself never appears.
        await expect(extensionPage.locator(explorerRowByPath('Q1'))).toBeVisible();
        await expect(extensionPage.locator(explorerRowByPath('Q2'))).toBeVisible();
    });
});

test.describe('@scoped Explorer view on a scoped connection', () => {
    test.beforeEach(async ({ s3 }) => {
        await clearBucket(s3, MINISTACK_DEFAULT_BUCKET);
        // Content both inside and outside the scope, so leakage is visible.
        await seedBucket(s3, [
            'team/reports/q1.txt',
            'team/notes.txt',
            'other/secret.txt',
        ], MINISTACK_DEFAULT_BUCKET);
    });

    test('the toggle is offered and browsing stays inside the scope', async ({ extensionPage, openSeededExplorerView }) => {
        await openSeededExplorerView({ bucketPath: BUCKET_PATH });

        // The breadcrumb spells out the whole location, bucket included, so the path
        // reads as the s3:// URI it is. What keeps the scope honest is navigability,
        // not omission: the bucket sits above the scope root and renders inert, while
        // 'team' — the scope root — is the go-home jump. Asserting the element and not
        // just the text, because an inert segment that silently became a link would
        // contain exactly the same characters.
        const breadcrumb = extensionPage.locator(sel.feBreadcrumb);
        await expect(breadcrumb).toContainText(MINISTACK_DEFAULT_BUCKET);
        await expect(breadcrumb).toContainText('team');
        await expect(breadcrumb.locator(`a:text-is("${MINISTACK_DEFAULT_BUCKET}")`)).toHaveCount(0);
        await expect(breadcrumb.locator('a:text-is("team")')).toHaveCount(1);

        // Only in-scope content is reachable.
        await expect(extensionPage.locator(sel.feRow('reports'))).toBeVisible();
        await expect(extensionPage.locator(sel.feRow('notes.txt'))).toBeVisible();
        await expect(extensionPage.locator(sel.feRow('other'))).toHaveCount(0);

        await extensionPage.locator(sel.feRow('reports')).dblclick();
        await expect(extensionPage.locator(sel.feRow('q1.txt'))).toBeVisible();
    });

    test('uploads land under the scope root', async ({ extensionPage, openSeededExplorerView, s3 }) => {
        await openSeededExplorerView({ bucketPath: BUCKET_PATH });
        await extensionPage.locator(sel.feRow('reports')).dblclick();
        await expect(extensionPage.locator(sel.feRow('q1.txt'))).toBeVisible();

        await dropFilesOnRow(extensionPage, sel.feRow('q1.txt'), [
            { name: 'q2.txt', content: 'scoped upload' },
        ]);

        await expect.poll(() => listKeys(s3), { timeout: 10_000 })
            .toContain('team/reports/q2.txt');
    });

    // The regression these guard: ExplorerItem keys are scope-relative, so an
    // action layer that forwarded them straight to S3 produced NoSuchKey for
    // every read action on a scoped connection.
    // Both read actions on the same row, both asserting the key is resolved to
    // /team/notes.txt rather than the scope-relative notes.txt. Download first: it
    // resolves against a network response, whereas the Share dialog is a modal
    // that would sit over the row the second action needs.
    test('download and pre-signed link both target the absolute key', async ({ extensionPage, openSeededExplorerView }) => {
        await openSeededExplorerView({ bucketPath: BUCKET_PATH });

        const getObjectOk = extensionPage.waitForResponse(
            resp => resp.url().includes('/team/notes.txt')
                && resp.request().method() === 'GET'
                && resp.status() === 200,
            { timeout: 15_000 },
        );
        await openFileRowKebab(extensionPage, 'notes.txt');
        await extensionPage.getByRole('menuitem', { name: 'Download' }).click();
        await getObjectOk;

        // PrimeNG leaves the closing menu in the DOM through its animation, and clicking
        // an item skips the 100ms reopen delay that would outlast it, so a second open
        // would match both copies.
        await expect(extensionPage.getByRole('menuitem', { name: 'Download' })).toHaveCount(0);

        await openFileRowKebab(extensionPage, 'notes.txt');
        await extensionPage.getByRole('menuitem', { name: 'Share…' }).click();

        const urlInput = extensionPage.locator(sel.presignedLinkUrl);
        await expect.poll(async () => await urlInput.inputValue(), { timeout: 15_000 })
            .toContain('/team/notes.txt');
    });

    test('deleting inside the scope targets the absolute key', async ({ extensionPage, openSeededExplorerView, s3 }) => {
        await openSeededExplorerView({ bucketPath: BUCKET_PATH });

        await extensionPage.locator(sel.feRowCheckbox('notes.txt')).click();
        await extensionPage.locator(`${sel.feActionDelete} button`).click();
        await sendHeldDelete(extensionPage);

        await expect.poll(() => listKeys(s3), { timeout: 10_000 })
            .toEqual(['other/secret.txt', 'team/reports/q1.txt']);
    });
});

// Everything below is scope-relative on screen and absolute on the wire. The
// assertions read listKeys() rather than the UI wherever they can, because the
// bug class these guard writes to the WRONG KEY while the screen looks right.
test.describe('@scoped Tree-table on a scoped connection', () => {
    test.beforeEach(async ({ s3 }) => {
        await clearBucket(s3, MINISTACK_DEFAULT_BUCKET);
        await seedBucket(s3, [
            'team/reports/q1.txt',
            'other/secret.txt',
        ], MINISTACK_DEFAULT_BUCKET);
    });

    // The tree-table's row drop reaches uploadFilesTo through its own producer, which
    // holds a scope-RELATIVE node prefix. The two-pane drop test above cannot cover
    // it: they are different producers into the same sink.
    test('a file dropped on a tree-table row lands under the scope root', async ({ extensionPage, openSeeded, s3 }) => {
        await openSeeded({ bucketPath: BUCKET_PATH });
        await expect(extensionPage.locator(explorerRowByPath('reports'))).toBeVisible();

        await dropFilesOnRow(extensionPage, explorerRowByPath('reports'), [
            { name: 'dropped.txt', content: 'via tree-table row' },
        ]);

        await expect.poll(() => listKeys(s3), { timeout: 15_000 })
            .toContain('team/reports/dropped.txt');
    });

    // Nothing selected takes the `: scopeRootId` fallback. A bare '' there would
    // prefill the bucket root and create the folder outside the scope.
    test('create folder with nothing selected targets the scope root', async ({ extensionPage, openSeeded, s3 }) => {
        await openSeeded({ bucketPath: BUCKET_PATH });
        await expect(extensionPage.locator(explorerRowByPath('reports'))).toBeVisible();

        await extensionPage.locator(`${sel.feActionCreateFolder} button`).click();
        await expect(extensionPage.locator(sel.createFolderLocation)).toHaveText('In: team/');
        const nameInput = extensionPage.locator(sel.createFolderInput);
        await nameInput.pressSequentially('archive');
        await extensionPage.locator(sel.createFolderSubmit).click();

        // Inside the scope, not at the bucket root: 'archive/' would mean the fallback
        // handed the dialog a bare '' instead of the scope root.
        await expect.poll(() => listKeys(s3), { timeout: 15_000 })
            .toContain('team/archive/');
    });
});

test.describe('@scoped Search on a scoped connection', () => {
    test.beforeEach(async ({ s3 }) => {
        await clearBucket(s3, MINISTACK_DEFAULT_BUCKET);
        await seedBucket(s3, [
            'team/reports/q1.txt',
            'other/secret.txt',
        ], MINISTACK_DEFAULT_BUCKET);
    });

    // "Entire bucket" means the whole SCOPE, not the whole bucket. The pill sends the
    // scope root; a bare '' would scan out of the scope and surface other/secret.txt.
    test('"Entire bucket" stays inside the scope', async ({ extensionPage, openSeededExplorerView }) => {
        await openSeededExplorerView({ bucketPath: BUCKET_PATH });

        await extensionPage.locator(sel.searchButton).click();
        await extensionPage.locator(sel.searchScopeEntire).click();
        await extensionPage.locator(sel.searchInput).fill('.txt');
        await extensionPage.locator(sel.searchFind).click();

        await expect(extensionPage.locator(searchResultRow('team/reports/q1.txt'))).toBeVisible();
        await expect(extensionPage.locator(searchResultRow('other/secret.txt'))).toHaveCount(0);
    });
});
