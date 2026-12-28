import { test, expect } from '../fixtures/extension';
import { resetBucketWith } from '../helpers/s3';
import { sel, explorerRowByPath } from '../helpers/selectors';
import { makeConnectionSeed } from '../helpers/connection-seed';
import { makeBaselineStorage } from '../fixtures/constants';
import { resetExtensionStorage } from '../helpers/extension-storage';

// Guards the build the suite loads: if the toggle is ever missing there, this
// fails first instead of every Explorer spec failing on a missing element.
test.describe('patched extension build (Explorer view toggle)', () => {
    test('renders the Explorer view toggle', async ({ extensionPage, openSeeded, s3 }) => {
        await resetBucketWith(s3, ['report.csv']);

        await openSeeded();

        // Visible, not merely attached: the toggle sits in a toolbar group whose
        // *ngIf is the thing under test, and an attached-but-collapsed toolbar
        // would pass the weaker assertion.
        await expect(extensionPage.locator(sel.explorerViewToggle)).toBeVisible();

        // Both segments are CSS masks over an SVG asset, and a renamed class collapses
        // one to zero width while leaving it "visible", so measure rather than trust
        // visibility.
        for (const segment of [sel.explorerViewOptionTreeTable, sel.explorerViewOptionExplorer]) {
            const icon = extensionPage.locator(segment);
            await expect(icon).toBeVisible();
            const box = await icon.boundingBox();
            expect(box!.width).toBeGreaterThan(8);
            expect(box!.height).toBeGreaterThan(8);
        }

        // The masked segment fails differently, and silently: the element keeps its
        // 1rem box whether or not the mask URL resolves, so a bad path just paints
        // nothing. The url is emitted relative to the output root and resolved against
        // the extension's `./index.html` base href — exactly the kind of thing that
        // survives a web build and breaks in the packaged one. Fetch it from inside
        // the extension origin, which is the only place that question has an answer.
        const maskStatus = await extensionPage.evaluate((testid) => {
            const el = document.querySelector(`[data-testid="${testid}"]`);
            if (!el) { return 'element-missing'; }
            const style = getComputedStyle(el);
            const declared = style.maskImage || style.webkitMaskImage;
            const url = declared?.match(/url\("?([^")]+)"?\)/)?.[1];
            if (!url) { return `no-mask:${declared}`; }
            return fetch(url).then(r => r.ok ? 'ok' : `http-${r.status}`, e => `fetch-failed:${e}`);
        }, 'explorer-view-option-explorer');
        expect(maskStatus).toBe('ok');
    });
});

// Both views publish their action buttons into the same shell toolbar row via
// ExplorerToolbarSlotService (the tree-table's own mechanism, extended to
// the two-pane view). The outgoing view's ngOnDestroy clears the slot and the
// incoming view's publish is deferred a microtask past its ngAfterViewInit —
// this guards that the row is never left empty across repeated toggles.
test.describe('Toolbar row survives repeated view toggling', () => {
    test('never goes empty across tree-table <-> Explorer round trips', async ({ extensionPage, openSeeded, s3 }) => {
        await resetBucketWith(s3, ['report.csv']);
        await openSeeded();

        // The views publish into the left group; the right holds only the view switch.
        const toolbar = extensionPage.locator('.p-toolbar-start');
        const explorerOpen = () => extensionPage.locator(sel.explorerViewOptionExplorer).click();
        const treeTableOpen = () => extensionPage.locator(sel.explorerViewOptionTreeTable).click();

        async function assertTreeTableRow() {
            await expect(extensionPage.locator(sel.explorerTree)).toBeVisible();
            await expect(toolbar.locator(sel.searchButton)).toBeVisible();
            // Only the two-pane binds (upload); the tree-table's uploader is a sibling
            // component with no action-upload testid, so this discriminates the two.
            await expect(toolbar.locator(sel.feActionUpload)).toHaveCount(0);
        }

        async function assertExplorerRow() {
            await expect(extensionPage.locator(sel.feFileList)).toBeVisible();
            await expect(toolbar.locator(sel.feActionUpload)).toBeVisible();
            await expect(toolbar.locator(sel.feActionCreateFolder)).toBeVisible();
        }

        await assertTreeTableRow();

        // Two rounds, not three: round 1 proves the slot publishes, round 2 proves it
        // republishes after a clear. A third repeats round 2 exactly.
        for (let round = 0; round < 2; round++) {
            await explorerOpen();
            await assertExplorerRow();

            await treeTableOpen();
            await assertTreeTableRow();
        }
    });
});

// <app-entry-icon> is declared in SvModule, which sets CUSTOM_ELEMENTS_SCHEMA: an
// undeclared component renders as an empty unknown element and nothing errors, so
// no unit test can reach this. Measure the box — visibility alone passes on a 0x0.
test.describe('entry icons are wired into the built bundle', () => {
    test('renders a filled folder and a typed file glyph in both views', async ({ extensionPage, openSeeded, s3 }) => {
        await resetBucketWith(s3, ['invoices/q3.csv', 'root.pdf']);

        await openSeeded();

        // minPx, not just non-zero: the theme sets `.pi { font-size: 1rem }` directly
        // on the glyph, which outranks any font-size inherited from this host. The
        // svg folder tracks the host regardless, so a file glyph that has stopped
        // inheriting still renders — just smaller than the folder beside it.
        async function assertIcon(rowSelector: string, inner: string, minPx: number) {
            const icon = extensionPage.locator(`${rowSelector} app-entry-icon`).first();
            await expect(icon.locator(inner)).toBeVisible();
            const box = await icon.boundingBox();
            expect(box!.width).toBeGreaterThan(minPx);
            expect(box!.height).toBeGreaterThan(minPx);
        }

        // The tree-table sets font-size: 1.5rem, so both branches must clear 20px.
        await assertIcon(explorerRowByPath('invoices'), 'svg', 20);
        await assertIcon(explorerRowByPath('root.pdf'), 'i.pi-file-pdf', 20);

        await extensionPage.locator(sel.explorerViewOptionExplorer).click();
        await expect(extensionPage.locator(sel.feFileList)).toBeVisible();

        await assertIcon(sel.feRow('invoices'), 'svg', 8);
        await assertIcon(sel.feRow('root.pdf'), 'i.pi-file-pdf', 8);
    });
});

// The baseline storage pins the tree-table for every other spec, which is what lets them
// keep addressing its DOM. That pin also hides the real first-time default, so this is the
// one place it is exercised.
test.describe('the view a first-time user lands on', () => {
    test('opens the two-pane Explorer when nothing has been chosen', async ({
        context, extensionPage, extensionId, s3,
    }) => {
        await resetBucketWith(s3, ['report.csv']);
        const seed = makeConnectionSeed();
        const baseline = makeBaselineStorage();
        delete baseline['explorer_view'];
        await resetExtensionStorage(context, { ...baseline, [seed.storageKey]: seed.record });

        await extensionPage.goto(
            `chrome-extension://${extensionId}/index.html#/s3-explorer?open=${seed.id}`);

        await expect(extensionPage.locator(sel.feFileList)).toBeVisible({ timeout: 15_000 });
        await expect(extensionPage.locator(sel.explorerTree)).toHaveCount(0);
    });

});
