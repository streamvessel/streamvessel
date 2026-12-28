import { type Page } from '@playwright/test';
import { test, expect } from '../../fixtures/web';
import { DESKTOP_VIEWPORT, PHONE_VIEWPORT, TABLET_VIEWPORT } from '../../fixtures/constants';
import { awaitTreeTableRows, openExplorerView } from '../../helpers/explorer';
import { explorerRowCheckboxByPath, sel } from '../../helpers/selectors';

// Folders drive the two-pane tree; the flat files drive the tree-table rows.
const SEED_KEYS = [
    ...Array.from({ length: 20 }, (_, i) => `folder-${String(i).padStart(2, '0')}/file.txt`),
    ...Array.from({ length: 20 }, (_, i) => `root-${String(i).padStart(2, '0')}.txt`),
];

// The connection and bucket dropdowns.
const EXPECTED_DROPDOWNS = 2;

const PHONE = PHONE_VIEWPORT;
const TABLET = TABLET_VIEWPORT;
const DESKTOP = DESKTOP_VIEWPORT;

// Anchored-to-trigger let the panel open leftward across its neighbour and overflow the viewport.
async function expectPanelAnchoredToRow(page: Page, dropdownIndex: number): Promise<void> {
    // PrimeNG 21 scales the panel in, so its edge settles a few frames after it shows.
    await expect.poll(() => page.evaluate(() => {
        const row = document.querySelector('app-bucket-selector .flex.flex-wrap')!;
        const panel = document.querySelector('.bucket-selector-panel')!;
        return Math.abs(panel.getBoundingClientRect().left - row.getBoundingClientRect().left);
    })).toBeLessThanOrEqual(2);
    const anchor = await page.evaluate(() => {
        const row = document.querySelector('app-bucket-selector .flex.flex-wrap')!;
        const panel = document.querySelector('.bucket-selector-panel')!;
        const doc = document.scrollingElement as HTMLElement;
        return {
            rowLeft: row.getBoundingClientRect().left,
            panelLeft: panel.getBoundingClientRect().left,
            panelRight: panel.getBoundingClientRect().right,
            clientWidth: doc.clientWidth,
            hOverflow: doc.scrollWidth - doc.clientWidth,
        };
    });
    expect(Math.abs(anchor.panelLeft - anchor.rowLeft),
        `dropdown ${dropdownIndex}: panel left ${anchor.panelLeft} vs row left ${anchor.rowLeft}`).toBeLessThanOrEqual(2);
    expect(anchor.panelRight,
        `dropdown ${dropdownIndex}: panel right ${anchor.panelRight} exceeds client width ${anchor.clientWidth}`)
        .toBeLessThanOrEqual(anchor.clientWidth);
    expect(anchor.hOverflow, 'the page must not scroll horizontally').toBe(0);
}

test.describe('Explorer chrome at phone width', () => {
    test.beforeEach(({ mockBackend }) => {
        mockBackend.seededKeys = SEED_KEYS;
    });

    // One open at phone width; every reading below is independent, hence expect.soft.
    test('[390] the phone layout: one dropdown line, a single-row header, and a full-height list',
        async ({ page, openSeeded }) => {
            await page.setViewportSize(PHONE);
            await openSeeded();
            await awaitTreeTableRows(page);

            await expect(page.locator('app-bucket-selector .p-select').first()).toBeVisible();
            const tops = await page.locator('app-bucket-selector .p-select')
                .evaluateAll(els => els.map(e => Math.round(e.getBoundingClientRect().top)));
            expect.soft(tops, 'both dropdowns must be present').toHaveLength(EXPECTED_DROPDOWNS);
            expect.soft(tops[0], `dropdowns are on different lines: ${tops.join(' vs ')}`).toBe(tops[1]);

            // Hard, and before the measurement: evaluate() waits only for attachment, so a
            // header that collapsed to 0px would read as 0 and satisfy the <= 48 below.
            await expect(page.locator('app-s3-explorer thead tr')).toBeVisible();
            const h = await page.locator('app-s3-explorer thead tr')
                .evaluate(el => el.getBoundingClientRect().height);
            expect.soft(h, `header is ${h.toFixed(0)}px — the wide-column set is still rendered`)
                .toBeLessThanOrEqual(48);
            // 2 columns (name, actions) + the checkbox th, which sits outside the *ngFor.
            await expect.soft(page.locator('app-s3-explorer thead th')).toHaveCount(3);
            await expect.soft(page.locator('app-s3-explorer thead th').nth(1)).toHaveText(/Name/);

            await expect.soft(page.locator('app-footer')).toBeHidden();

            const m = await page.evaluate(() => {
                const body = document.querySelector('app-s3-explorer .p-treetable-scrollable-body')!;
                const r = body.getBoundingClientRect();
                const doc = document.scrollingElement as HTMLElement;
                return {
                    share: r.height / window.innerHeight,
                    gapBelow: window.innerHeight - r.bottom,
                    docOverflow: doc.scrollHeight - doc.clientHeight,
                };
            });

            expect.soft(m.share, `list is ${(m.share * 100).toFixed(0)}% of the screen`).toBeGreaterThan(0.70);
            expect.soft(m.gapBelow, `${m.gapBelow.toFixed(0)}px of dead space below the list`).toBeLessThanOrEqual(12);
            expect.soft(m.docOverflow, 'the window must not scroll').toBeLessThanOrEqual(1);
        });

    // The rendered view is decided once, at mount. Resizing after that must not
    // replace it — anything open in it (an upload picker, a search) would be
    // destroyed with it. Only the chrome responds to width: the shell's toolbar
    // row hides below 768 (taking the toggle with it) and the view renders its
    // own actions row instead, like the tree-table's mobile layout.
    test('the two-pane view survives narrowing once mounted', async ({ page, openSeeded }) => {
        await page.setViewportSize(DESKTOP);
        await openSeeded();
        await awaitTreeTableRows(page);
        await expect(page.locator(sel.explorerViewToggle)).toBeVisible();

        await openExplorerView(page);
        await expect(page.locator('app-file-explorer')).toBeVisible();

        await page.setViewportSize(PHONE);
        await expect(page.locator(sel.explorerViewToggle)).toHaveCount(0);
        await expect(page.locator('app-file-explorer')).toBeVisible();
        await expect(page.locator('app-s3-explorer')).toHaveCount(0);
        // The shell toolbar is hidden below 768, so the actions must move into the view.
        await expect(page.locator(sel.feActionUpload)).toBeVisible();

        await page.setViewportSize(DESKTOP);
        await expect(page.locator(sel.explorerViewToggle)).toBeVisible();
        await expect(page.locator('app-file-explorer')).toBeVisible();
    });

    test.describe('with the Explorer saved', () => {
        test.use({ explorerView: 'explorer' });

        // Opened ON a narrow screen the shell starts on the tree-table even when the
        // saved view is the Explorer — the two-pane layout is not built for phones.
        // Widening must not swap it away either; the user switches manually.
        test('opened on a phone the shell starts on the tree-table even when the Explorer is the saved view', async ({ page, openSeeded }) => {
            await page.setViewportSize(PHONE);
            await openSeeded();
            await awaitTreeTableRows(page);

            await expect(page.locator('app-s3-explorer')).toBeVisible();
            await expect(page.locator('app-file-explorer')).toHaveCount(0);

            await page.setViewportSize(DESKTOP);
            await expect(page.locator(sel.explorerViewToggle)).toBeVisible();
            await expect(page.locator('app-s3-explorer')).toBeVisible();
            await expect(page.locator('app-file-explorer')).toHaveCount(0);

            // The toggle reflects what is on screen, not the persisted preference —
            // the Explorer segment must not read as selected while the tree-table is
            // what renders, and picking it must end the forcing and switch the view.
            const treeTableSegment = page.locator('.p-togglebutton', { has: page.locator(sel.explorerViewOptionTreeTable) });
            await expect(treeTableSegment).toHaveClass(/(^|\s)p-togglebutton-checked(\s|$)/);
            await page.locator(sel.explorerViewOptionExplorer).click();
            await expect(page.locator('app-file-explorer')).toBeVisible();
            await expect(page.locator('app-s3-explorer')).toHaveCount(0);
        });
    });

    // The bug this gate used to have: a resize destroying an in-flight dialog.
    test('an open upload dialog survives narrowing', async ({ page, mockBackend, openSeededExplorerView }) => {
        mockBackend.seededKeys = ['empty/'];
        await page.setViewportSize(DESKTOP);
        await openSeededExplorerView();

        await page.locator(sel.feRow('empty')).dblclick();
        await expect(page.locator(sel.feFileListEmpty)).toBeVisible();
        await page.locator(sel.feFileListEmptyUpload).click();
        await expect(page.locator('app-file-uploader')).toBeVisible();

        await page.setViewportSize(PHONE);

        await expect(page.locator('app-file-explorer')).toBeVisible();
        await expect(page.locator('app-file-uploader')).toBeVisible();
        await expect(page.locator('app-s3-explorer')).toHaveCount(0);
    });

    // Positive controls at the boundary: 768 must behave like desktop. Without
    // these, a breakpoint written `768px` instead of `767.98px` would still pass
    // every other assertion here.
    for (const [label, viewport] of [['768', TABLET], ['1280', DESKTOP]] as const) {
        test(`[${label}] keeps the switch and the full column set, hides the footer`, async ({ page, openSeeded }) => {
            await page.setViewportSize(viewport);
            await openSeeded();
            await awaitTreeTableRows(page);

            await expect.soft(page.locator(sel.explorerViewToggle)).toBeVisible();
            await expect.soft(page.locator('app-s3-explorer thead th')).toHaveCount(6);
            // The footer is hidden in explorer views at every width, not just below 768px.
            await expect.soft(page.locator('app-footer')).toBeHidden();
        });
    }

    // The row-scoped group takes the row past the width of a phone. Scrolling it keeps
    // the list tall; wrapping would spend a second row of chrome on every phone.
    test('[390] the action row scrolls sideways rather than wrapping', async ({ page, openSeeded }) => {
        await page.setViewportSize(PHONE);
        await openSeeded();
        await awaitTreeTableRows(page);

        // Folders sort first, so these three are the top rows of the seeded listing.
        for (const path of ['folder-00', 'folder-01', 'folder-02']) {
            await page.locator(explorerRowCheckboxByPath(path)).click();
        }
        await expect(page.locator(sel.selectionCountChip)).toHaveText('3 selected');
        // The row overflows 390px by a small margin, so measuring a half-rendered
        // toolbar reads as "it fits". Wait for its last button. The selection is already
        // pinned by the count above; this waits on the render, not on the selection.
        await expect(page.locator(sel.feActionDelete)).toBeVisible();

        const m = await page.evaluate(() => {
            const group = document.querySelector('app-s3-explorer .p-toolbar-end')!;
            const toolbar = document.querySelector('app-s3-explorer .p-toolbar')!;
            return {
                overflows: group.scrollWidth > group.clientWidth,
                // scrollWidth also exceeds clientWidth under overflow: visible, so the
                // pair below would pass with the scrolling removed and buttons clipped.
                overflowX: getComputedStyle(group).overflowX,
                rows: Math.round(toolbar.getBoundingClientRect().height / 48),
            };
        });

        expect(m.overflows, 'the row must be wider than the screen, or it is not scrolling').toBe(true);
        expect(m.overflowX, 'the row overflows but does not scroll').toBe('auto');
        expect(m.rows, 'the action row wrapped instead of scrolling').toBe(1);
    });

    // The Explorer's mobile row is a copy of the tree-table's above, and the test
    // above cannot see it: it measures app-s3-explorer only.
    test('[390] the two-pane action row scrolls sideways rather than wrapping', async ({ page, openSeededExplorerView }) => {
        await page.setViewportSize(DESKTOP);
        await openSeededExplorerView();

        for (const name of ['root-00.txt', 'root-01.txt', 'root-02.txt']) {
            await page.locator(sel.feRowCheckbox(name)).click();
        }

        await page.setViewportSize(PHONE);
        // The row overflows 390px by a small margin, so measuring a half-rendered
        // toolbar reads as "it fits". Wait for its last button, in the mobile row: the
        // desktop layout has one too, on screen until the narrowing takes effect.
        await expect(page.locator('app-file-explorer .fe-mobile-actions').locator(sel.feActionDelete)).toBeVisible();

        const m = await page.evaluate(() => {
            const group = document.querySelector('app-file-explorer .fe-mobile-actions')!;
            // .p-button, not the p-button host: the host is inline, so its box is a
            // text line rather than the rendered button.
            const button = group.querySelector('.p-button')!;
            return {
                overflows: group.scrollWidth > group.clientWidth,
                // scrollWidth also exceeds clientWidth under overflow: visible, so the
                // pair below would pass with the scrolling removed and buttons clipped.
                overflowX: getComputedStyle(group).overflowX,
                // Against the button rather than a fixed row height, which the theme owns.
                rows: group.getBoundingClientRect().height / button.getBoundingClientRect().height,
            };
        });

        expect.soft(m.overflows, 'the row must be wider than the screen, or it is not scrolling').toBe(true);
        expect.soft(m.overflowX, 'the row overflows but does not scroll').toBe('auto');
        expect.soft(m.rows, `the action row is ${m.rows.toFixed(2)} buttons tall — it wrapped`).toBeLessThan(1.5);
    });

    for (const [label, viewport] of [['390', PHONE], ['768', TABLET], ['1280', DESKTOP]] as const) {
        test(`[${label}] the open dropdown panel is at least as wide as its trigger`, async ({ page, openSeeded }) => {
            await page.setViewportSize(viewport);
            await openSeeded();
            await awaitTreeTableRows(page);

            const triggers = page.locator('app-bucket-selector .p-select');
            await expect(triggers.first()).toBeVisible();
            await expect(triggers, 'both the connection and bucket dropdowns must be present')
                .toHaveCount(EXPECTED_DROPDOWNS);

            // Exercise both dropdowns, not just the first: the bucket (right-hand)
            // one is the one PrimeNG's collision handling drags leftward across
            // its neighbour on narrow screens, so it's the one that matters here.
            for (let i = 0; i < EXPECTED_DROPDOWNS; i++) {
                await triggers.nth(i).click();
                await expect(page.locator('.bucket-selector-panel').first()).toBeVisible();

                const widths = await page.evaluate(idx => {
                    const trigger = document.querySelectorAll('app-bucket-selector .p-select')[idx];
                    const panel = document.querySelector('.bucket-selector-panel')!;
                    return {
                        trigger: trigger.getBoundingClientRect().width,
                        panel: panel.getBoundingClientRect().width,
                    };
                }, i);
                expect(
                    widths.panel,
                    `dropdown ${i}: panel ${widths.panel.toFixed(0)}px vs trigger ${widths.trigger.toFixed(0)}px`,
                ).toBeGreaterThanOrEqual(widths.trigger);

                // PrimeNG's own `.p-select-overlay { min-width: 100% }` already makes
                // panel >= trigger true for free, so that alone proves nothing. The
                // widening rule yields min(92vw, 26rem) ~= 364px against a ~168px
                // trigger; this floor is what separates the two.
                expect(
                    widths.panel,
                    `dropdown ${i}: panel is only ${widths.panel.toFixed(0)}px — the widening rule did not apply`,
                ).toBeGreaterThan(300);

                // eslint-disable-next-line playwright/no-conditional-in-test -- parameterised sweep: the anchoring property only holds below 768px
                if (label === '390') await expectPanelAnchoredToRow(page, i);

                // Clicking the trigger again toggles the panel closed (PrimeNG's
                // onContainerClick), so the next iteration opens a clean panel.
                await triggers.nth(i).click();
                await expect(page.locator('.bucket-selector-panel')).toHaveCount(0);
            }
        });
    }
});
