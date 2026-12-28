import { test, expect, MOCK_CONNECTION } from '../../fixtures/web';
import { sel } from '../../helpers/selectors';

// Both panes read the same backend route: each calls listItems(), which differ only
// by a `foldersOnly` flag the mock ignores. Both land on
// GET /be/api/s3/list/page?...&path=<folderId>, which is exactly what seedListing() keys
// on — so seeding the root and the 'docs/' id serves both panes.
const CONNECTION = { ...MOCK_CONNECTION, connectionName: 'explorer-two-pane' };

// Delimiter-style listing entries, matching what the backend returns per prefix:
// a folder is a key with a trailing slash (mapListing keys off exactly that),
// and folders carry no meaningful size/date — the mapper ignores both.
const DOCS_FOLDER = { bucket: 'mock-bucket', key: 'docs/', size: 0, lastModified: '2026-01-01T00:00:00Z' };
const README = { bucket: 'mock-bucket', key: 'docs/readme.txt', size: 11, lastModified: '2026-01-01T00:00:00Z' };

test.describe('web Explorer (mocked backend)', () => {
    test('toggling to Explorer shows the folder tree, breadcrumb, and file list; drilling into a folder updates the URL path param',
        async ({ page, mockBackend }) => {
            const connectionId = mockBackend.seedConnection(CONNECTION).connectionId!;
            mockBackend.setBuckets(connectionId, ['mock-bucket']);
            // Root holds a single 'docs/' folder, so the first file-row is unambiguously
            // the folder we drill into below; the second seeds that folder's contents.
            // The prefix key is trailing-slashed ('docs/') because the app
            // navigates by folder id and sends that verbatim as ?path=. Seeding the old
            // slash-free 'docs' makes the mock miss and the listing come back empty,
            // which the readme assertion below is here to catch.
            mockBackend.seedListing(connectionId, 'mock-bucket', '', [DOCS_FOLDER]);
            mockBackend.seedListing(connectionId, 'mock-bucket', 'docs/', [README]);

            await page.goto(`/s3-explorer/${connectionId}`);

            // 1. Click the "Explorer" option in the view toggle.
            const toggle = page.locator('[data-testid="explorer-view-toggle"]');
            await expect(toggle).toBeVisible({ timeout: 10_000 });
            // Icon-only toggle: the "Explorer" text was dropped for tooltip-only labels.
            await toggle.locator('[data-testid="explorer-view-option-explorer"]').click();

            // 2. Assert the two-pane landmarks are all present AND visible. The
            //    file-list must be visible (not merely attached) — a 0x0 collapse of
            //    the table inside the splitter panel would still be "attached", so
            //    toBeVisible is the assertion that guards the right pane actually
            //    rendering its rows.
            await expect(page.locator('[data-testid="explorer-breadcrumb"] nav')).toBeVisible({ timeout: 10_000 });
            await expect(page.locator('p-tree[data-testid="folder-tree"].p-tree')).toBeVisible({ timeout: 10_000 });
            await expect(page.locator('[data-testid="file-list"]')).toBeVisible({ timeout: 10_000 });
            // Also confirm the table header rendered (proves p-table actually initialized).
            await expect(page.locator('[data-testid="file-list"] .p-datatable-thead')).toBeVisible({ timeout: 10_000 });

            // 3. Double-click the first file-row (which is the "docs" folder) and
            //    assert the URL gains a ?path= query param, reflecting navigation into
            //    the folder.
            // The p-splitter panel intercepts pointer events (a PrimeNG splitter
            // implementation detail), so we dispatch the dblclick event in-page to
            // bypass Playwright's hit-test.
            const firstRow = page.locator('tr[data-testid^="file-row-"]').first();
            await expect(firstRow).toBeVisible({ timeout: 10_000 });
            await firstRow.evaluate((el: HTMLElement) =>
                el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))
            );
            await expect(page).toHaveURL(/[?&]path=/, { timeout: 10_000 });
            // Assert the folder's CONTENTS, not just the URL. The URL check alone is
            // satisfied by any ?path= value, so a broken id contract — navigating to a
            // display name instead of the folder id, or re-prefixing an already-absolute
            // one — would still match it while the listing silently came back empty.
            // This row is what pins the contract: it only resolves when the app requests
            // the id the mock is keyed on.
            await expect(page.locator('[data-testid="file-row-readme.txt"]')).toBeVisible({ timeout: 10_000 });

            // 4. Click the first breadcrumb link to navigate back to the root and
            //    assert the path param is gone (or empty).
            const breadcrumbLink = page.locator('[data-testid="explorer-breadcrumb"] a').first();
            await expect(breadcrumbLink).toBeVisible({ timeout: 10_000 });
            await breadcrumbLink.click();
            await expect(page).not.toHaveURL(/[?&]path=[^&]+/, { timeout: 10_000 });
        });

    // Sizes chosen so name order and size order disagree: by name it is
    // big.bin < small.txt, by size it is small.txt < big.bin. A stale render or a
    // no-op comparator therefore fails rather than accidentally matching.
    const SORT_FOLDER = { bucket: 'mock-bucket', key: 'zzz-folder/', size: 0, lastModified: '2026-01-01T00:00:00Z' };
    const BIG = { bucket: 'mock-bucket', key: 'big.bin', size: 900, lastModified: '2026-01-01T00:00:00Z' };
    const SMALL = { bucket: 'mock-bucket', key: 'small.txt', size: 1, lastModified: '2026-02-01T00:00:00Z' };

    test('the file list groups folders and sorts by size in both directions', async ({ page, mockBackend }) => {
        const connectionId = mockBackend.seedConnection(CONNECTION).connectionId!;
        mockBackend.setBuckets(connectionId, ['mock-bucket']);
        mockBackend.seedListing(connectionId, 'mock-bucket', '', [BIG, SORT_FOLDER, SMALL]);

        await page.goto(`/s3-explorer/${connectionId}`);

        const toggle = page.locator('[data-testid="explorer-view-toggle"]');
        await expect(toggle).toBeVisible({ timeout: 10_000 });
        // Icon-only toggle: the "Explorer" text was dropped for tooltip-only labels.
        await toggle.locator('[data-testid="explorer-view-option-explorer"]').click();
        await expect(page.locator('[data-testid="file-list"] .p-datatable-thead')).toBeVisible({ timeout: 10_000 });

        // Reads the rendered DOM order, which is what virtual scroll could get wrong.
        const rowNames = () => page.locator('tr[data-testid^="file-row-"]')
            .evaluateAll(els => els.map(el => el.getAttribute('data-testid')!.replace('file-row-', '')));

        // This first assertion is the discriminating one: the rows arrive sorted
        // folder-first, and the folder is named zzz-* so raw listing order or a
        // plain name sort would both put it LAST. It fails against a build without
        // the shared comparator. (The Size assertions below are weaker than they
        // look — PrimeNG's stock comparator also sinks a null-size row on
        // descending, so they alone would not catch a missing [customSort].)
        await expect.poll(rowNames, { timeout: 10_000 }).toEqual(['zzz-folder', 'big.bin', 'small.txt']);

        // The p-splitter panel swallows pointer events (see the dblclick note in
        // the test above), so dispatch the click in-page rather than hit-testing.
        const sizeHeader = page.locator('[data-testid="file-list-sort-size"]');
        const clickSize = () => sizeHeader.evaluate((el: HTMLElement) =>
            el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));

        // First click: size ascending. Folder stays on top, files smallest-first.
        await clickSize();
        await expect.poll(rowNames, { timeout: 10_000 }).toEqual(['zzz-folder', 'small.txt', 'big.bin']);

        // Second click: size descending. Files largest-first, folder to the bottom.
        // This is the assertion that matters — ascending alone is satisfied by the
        // default name sort, which already groups folders first.
        await clickSize();
        await expect.poll(rowNames, { timeout: 10_000 }).toEqual(['big.bin', 'small.txt', 'zzz-folder']);
    });

    // The measured element is the name <span>, which ellipsizes via its own
    // overflow-hidden/text-overflow-ellipsis classes — not the <td> rule in
    // file-explorer.component.scss. Both must hold: text-overflow needs the
    // element that overflows to be the one carrying it, so moving the classes
    // to the flex wrapper clips the name mid-glyph with nothing else going red.
    const LONG_NAME = `${'a-really-very-extremely-long-segment-'.repeat(6)}must-not-clip-mid-glyph.pdf`;

    test('a name too long for its column ellipsizes', async ({ page, mockBackend }) => {
        const connectionId = mockBackend.seedConnection(CONNECTION).connectionId!;
        mockBackend.setBuckets(connectionId, ['mock-bucket']);
        mockBackend.seedListing(connectionId, 'mock-bucket', '', [
            { bucket: 'mock-bucket', key: LONG_NAME, size: 11, lastModified: '2026-01-01T00:00:00Z' },
        ]);

        await page.goto(`/s3-explorer/${connectionId}`);
        await page.locator('[data-testid="explorer-view-option-explorer"]').click();
        await expect(page.locator('[data-testid="file-list"]')).toBeVisible();

        const name = page.locator(sel.feRowName(LONG_NAME));
        await expect(name).toBeVisible();

        const probe = await name.evaluate((el: HTMLElement) => ({
            overflows: el.scrollWidth > el.clientWidth,
            textOverflow: getComputedStyle(el).textOverflow,
            overflowX: getComputedStyle(el).overflowX,
        }));

        expect(probe.overflows).toBe(true);
        expect(probe.textOverflow).toBe('ellipsis');
        expect(probe.overflowX).toBe('hidden');
    });

    // The tree-table half, folded in from its own spec: the only web-mode assertion
    // on tree-table rows rather than Explorer-view or search rows.
    test('renders seeded objects for a pre-existing connection', async ({ page, mockBackend }) => {
        const connectionId = mockBackend.seedConnection(CONNECTION).connectionId!;
        mockBackend.setBuckets(connectionId, ['mock-bucket']);
        // Delimiter-style, like every other listing here: one level, with the folder as
        // its own trailing-slashed key. The tree-table reads the same rows the Explorer
        // pane does, so a deep key seeded at the root is a shape no backend returns.
        mockBackend.seedListing(connectionId, 'mock-bucket', '', [
            {
                bucket: 'mock-bucket',
                key: 'hello.txt',
                size: 11,
                lastModified: '2026-01-01T00:00:00Z',
            },
            DOCS_FOLDER,
        ]);
        mockBackend.seedListing(connectionId, 'mock-bucket', 'docs/', [README]);

        await page.goto(`/s3-explorer/${connectionId}`);

        await expect(page.locator(sel.explorerTree)).toBeVisible();
        await expect(page.locator('[data-testid="explorer-row-hello.txt"]')).toBeVisible();
        await expect(page.locator('[data-testid="explorer-row-docs"]')).toBeVisible();

        // Expanding lists the folder by its own id and hangs its rows under it.
        await page.locator('[data-testid="explorer-row-docs"] .p-treetable-toggler').click();
        await expect(page.locator('[data-testid="explorer-row-docs/readme.txt"]')).toBeVisible();
    });
});
