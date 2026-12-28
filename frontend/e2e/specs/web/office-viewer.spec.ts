import { test, expect, MOCK_CONNECTION } from '../../fixtures/web';
import { sel } from '../../helpers/selectors';
import { openExplorerView } from '../../helpers/explorer';
import { expectSandboxed, frameReach, routePresignedPdfs } from '../../helpers/pdf';
import { makeDocx, makeWorkbook, openOfficeFrame } from '../../helpers/office';

/** The frame's sandbox and CSP are only real in a browser. */

const TEXT = 'Hello from a sandboxed Word document';
const BUCKET = 'https://bucket.example';
const OUTSIDE = 'https://outside.example/';
const CONNECTION = { ...MOCK_CONNECTION, connectionName: 'office' };

let files: Record<string, Buffer>;

test.beforeAll(async () => {
    const sheets = {
        Budget: [['Item', 'Cost'], ['Rent', 1200], ['Food', 300]],
        Notes: [['Paid on the first of the month']],
    };
    files = {
        'report.docx': await makeDocx(TEXT, OUTSIDE),
        'budget.xlsx': makeWorkbook(sheets),
        'budget.ods': makeWorkbook(sheets, 'ods'),
        // Narrow columns, as Excel saves them, and one hidden.
        'layout.xlsx': makeWorkbook({
            Layout: [['Name', 'Secret', 'Amount'], ['Alexandra Longname', 'hidden', 1234567.891]],
        }, 'xlsx', { Layout: [{ wch: 4 }, { hidden: true }, { wch: 3 }] }),
        // More rows than a page should draw at once.
        'long.xlsx': makeWorkbook({
            Long: Array.from({ length: 3000 }, (_, row) => [`Row ${row + 1}`, row + 1]),
        }),
    };
});

test.beforeEach(async ({ page, mockBackend }) => {
    const connectionId = mockBackend.seedConnection(CONNECTION).connectionId!;
    mockBackend.setBuckets(connectionId, ['mock-bucket']);
    mockBackend.seedListing(connectionId, 'mock-bucket', '', Object.entries(files).map(([key, body]) =>
        ({ bucket: 'mock-bucket', key, size: body.length, lastModified: '2026-01-01T00:00:00Z' })));
    await routePresignedPdfs(page, BUCKET, files);
    await page.goto(`/s3-explorer/${connectionId}`);
    await openExplorerView(page);
    await expect(page.locator(sel.feRow('report.docx'))).toBeVisible({ timeout: 10_000 });
});

test('a Word document renders in a frame with no access to the app, and its links go nowhere', async ({ page }) => {
    const frame = await openOfficeFrame(page, 'report.docx');
    await expect(frame.locator('section.docx')).toContainText(TEXT, { timeout: 20_000 });
    await expect.soft(frame.locator('#zoomLevel')).toHaveText(/%$/);

    const fetches = { backend: '/be/auth' };
    expectSandboxed(await frameReach(frame, fetches), fetches);

    // A link out of the document would show another site inside the viewer window.
    const outside: string[] = [];
    await page.route(`${OUTSIDE}**`, route => { outside.push(route.request().url()); return route.abort(); });
    const link = frame.getByText('Leave the document');
    await expect.soft(link.locator('xpath=ancestor-or-self::a')).toHaveAttribute('title', OUTSIDE);
    await link.click();
    await expect.soft(frame.locator('section.docx')).toContainText(TEXT);
    expect.soft(outside, 'no request leaves for the link').toEqual([]);
});

for (const name of ['budget.xlsx', 'budget.ods']) {
    test(`${name} shows its sheets as tables, one tab each`, async ({ page }) => {
        const frame = await openOfficeFrame(page, name);
        const table = frame.locator('#sheet table');
        await expect(table).toBeVisible({ timeout: 20_000 });
        // Excel's column letters and row numbers, with the values set as text.
        await expect.soft(table.locator('thead th').nth(1)).toHaveText('A');
        await expect.soft(table.locator('tbody tr[data-p]').nth(1)).toContainText('Rent');
        await expect.soft(table.locator('tbody tr[data-p]').nth(1).locator('td.number')).toHaveText('1200');
        await expect.soft(page.getByTestId('viewer-chip-details')).toHaveText('2 sheets');

        const tabs = frame.getByRole('tab');
        await expect.soft(tabs).toHaveText(['Budget', 'Notes']);
        await tabs.nth(1).click();
        await expect.soft(table).toContainText('Paid on the first of the month');
        await expect.soft(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
        await tabs.nth(1).press('ArrowLeft');
        await expect.soft(tabs.nth(0)).toHaveAttribute('aria-selected', 'true');

        const fetches = { backend: '/be/auth' };
        expectSandboxed(await frameReach(frame, fetches), fetches);
    });
}

test('a sheet fits its numbers, leaves hidden columns out, and shows a cell in full', async ({ page }) => {
    const frame = await openOfficeFrame(page, 'layout.xlsx');
    const table = frame.locator('#sheet table');
    await expect(table).toBeVisible({ timeout: 20_000 });
    await expect.soft(table.locator('thead th')).toHaveText(['', 'A', 'C']);
    await expect.soft(table).not.toContainText('hidden');
    await expect.soft(frame.locator('#notice')).toHaveText('1 hidden column is not shown.');

    // A number is widened to fit, never cut.
    const amount = table.locator('td.number');
    await expect.soft(amount).toHaveText('1234567.891');
    expect.soft(await amount.evaluate(cell => cell.scrollWidth <= cell.clientWidth)).toBe(true);

    // The cell bar shows what a narrow column cuts.
    await table.locator('tbody tr[data-p]').nth(1).locator('td').first().click();
    await expect.soft(frame.locator('#cellAddress')).toHaveText('A2');
    await expect.soft(frame.locator('#cellContent')).toHaveText('Alexandra Longname');
    await frame.locator('#sheet').press('ArrowRight');
    await expect.soft(frame.locator('#cellAddress')).toHaveText('C2');
});

test('a long sheet draws only the rows in view, and Find reaches any of them', async ({ page }) => {
    const frame = await openOfficeFrame(page, 'long.xlsx');
    const table = frame.locator('#sheet table');
    await expect(table).toContainText('Row 1', { timeout: 20_000 });
    expect.soft(await table.locator('tbody tr[data-p]').count()).toBeLessThan(200);
    await expect.soft(frame.locator('#notice')).toBeHidden();

    await frame.locator('#findInput').fill('row 2999');
    await expect.soft(frame.locator('#findCount')).toHaveText('1 of 1');
    await expect.soft(frame.locator('#cellAddress')).toHaveText('A2999');
    await expect.soft(table.locator('td.selected')).toHaveText('Row 2999');
    await expect.soft(table.locator('td.selected')).toBeInViewport();

    // Ctrl+F comes back to the field; Escape clears it.
    await frame.locator('#sheet').press('Control+f');
    await expect.soft(frame.locator('#findInput')).toBeFocused();
    await frame.locator('#findInput').press('Escape');
    await expect.soft(frame.locator('#findCount')).toHaveText('');

    // Then it lets go of the selected cell, and with nothing left in the sheet closes the window.
    await expect(table.locator('td.selected')).toHaveCount(1);
    await frame.locator('#sheet').press('Escape');
    await expect(table.locator('td.selected')).toHaveCount(0);
    await expect(page.getByTestId('viewer-shell')).toBeVisible();
    await frame.locator('#sheet').press('Escape');
    await expect(page.getByTestId('viewer-shell')).toBeHidden();
});
