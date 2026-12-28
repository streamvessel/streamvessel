import { type Locator, type Page } from '@playwright/test';
import { test, expect, type WebMockBackend, type WebOpenSeeded } from '../../fixtures/web';
import { DESKTOP_VIEWPORT, PHONE_VIEWPORT } from '../../fixtures/constants';
import { awaitTreeTableRows, dragBy, openRowMenu } from '../../helpers/explorer';
import { PRESIGN_ROUTE } from '../../helpers/pdf';

/**
 * The log viewer's layout on a phone and on a desktop. The mock serves no `GET /object`, so the
 * spec answers it with a link of its own and serves the log lines from there. DuckDB-wasm runs
 * for real: the layout depends on what it loads (the fields, the histogram, the rows).
 *
 * `SHOTS_DIR=<dir>` also saves a screenshot of every step, for a pull request's before and after.
 */
const SHOTS_DIR = process.env['SHOTS_DIR'];

/** Sixty JSON lines per file, every fifth an error. */
function logLines(file: number): string {
    const levels = ['info', 'info', 'warn', 'error', 'debug'];
    return Array.from({ length: 60 }, (_, i) => JSON.stringify({
        time: new Date(Date.UTC(2026, 10, 20, 12, file * 10 + (i % 10), i)).toISOString(),
        level: levels[i % levels.length],
        message: `request ${file}-${i} handled by worker`,
        status: [200, 200, 404, 500][i % 4],
        path: `/api/items/${i}`,
        headers: { 'user-agent': 'curl/8', 'x-id': `${file}-${i}` },
    })).join('\n') + '\n';
}

const FILES: Record<string, string> = { 'logs/app-1.jsonl': logLines(1), 'logs/app-2.jsonl': logLines(2) };

async function openLogs(page: Page, viewport: { width: number; height: number },
                        mockBackend: WebMockBackend, openSeeded: WebOpenSeeded): Promise<Locator> {
    mockBackend.seededKeys = Object.entries(FILES).map(([key, body]) => ({ key, size: body.length }));
    await page.route(PRESIGN_ROUTE, async route => {
        const key = new URL(route.request().url()).searchParams.get('key') ?? '';
        await route.fulfill({ json: { presignedLink: `${new URL(page.url()).origin}/__logs/${key}` } });
    });
    await page.route('**/__logs/**', route => route.fulfill({
        body: FILES[decodeURIComponent(new URL(route.request().url()).pathname.replace('/__logs/', ''))] ?? '',
        contentType: 'application/x-ndjson',
    }));
    await page.setViewportSize(viewport);
    await openSeeded();
    await awaitTreeTableRows(page);
    await openRowMenu(page, 'logs', 'View logs');
    const viewer = page.getByTestId('log-viewer');
    await expect(viewer.getByTestId('log-viewer-status')).toContainText(/\b120 rows/, { timeout: 60_000 });
    return viewer;
}

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS_DIR) { return; }
    // Popovers and the dialog animate in.
    await page.waitForFunction(() => document.getAnimations().every(a => a.playState !== 'running'));
    await page.screenshot({ path: `${SHOTS_DIR}/${name}.png` });
}

async function box(locator: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
    const b = await locator.boundingBox();
    expect(b, 'element has a box').not.toBeNull();
    return b!;
}

test.describe('Log viewer layout', () => {
    test.setTimeout(120_000);

    test('[390] a phone: the whole screen, the sidebar and schema behind buttons, the rows given the room',
        async ({ page, mockBackend, openSeeded }) => {
            const viewer = await openLogs(page, PHONE_VIEWPORT, mockBackend, openSeeded);
            const { width, height } = PHONE_VIEWPORT;

            const dialog = await box(page.locator('.p-dialog.sv-log-window'));
            expect.soft(dialog.width, 'the window spans the screen').toBe(width);
            expect.soft(dialog.height, 'the window spans the screen').toBe(height);
            const overflow = () => viewer.evaluate(el => el.scrollWidth - el.clientWidth);

            // The window is draggable and resizable on a desktop; on a phone it stays the screen.
            await expect.soft(page.locator('.sv-log-window .p-resizable-handle')).toBeHidden();
            await dragBy(page, page.locator('.sv-log-window .p-dialog-title'), 60, 80);
            expect.soft(await box(page.locator('.p-dialog.sv-log-window')), 'a drag leaves the sheet in place')
                .toEqual({ x: 0, y: 0, width, height });

            // Events: the rows across, the summary under the time, the sidebar behind a button.
            await viewer.getByTestId('log-viewer-view-events').click();
            await shot(page, 'phone-events');
            await expect.soft(viewer.getByTestId('log-viewer-fields')).toHaveCount(0);
            const rows = await box(viewer.getByTestId('log-viewer-table'));
            expect.soft(rows.width, 'the rows span the window').toBeGreaterThan(width - 40);
            expect.soft(rows.height, 'the rows keep most of the screen').toBeGreaterThan(height * 0.55);
            const summary = await box(viewer.getByTestId('log-viewer-row').first().getByTestId('log-viewer-summary'));
            expect.soft(summary.width, 'the summary has a line of its own').toBeGreaterThan(width * 0.75);
            expect.soft(await overflow(), 'nothing scrolls sideways').toBeLessThanOrEqual(0);

            const toggle = viewer.getByTestId('log-viewer-fields-toggle');
            await toggle.click();
            await shot(page, 'phone-events-fields');
            await expect.soft(viewer.getByTestId('log-viewer-fields')).toBeVisible();
            await expect.soft(viewer.getByTestId('log-viewer-table')).toBeHidden();
            await viewer.getByRole('button', { name: 'error', exact: true }).click();
            await toggle.click();
            await expect(viewer.getByTestId('log-viewer-status')).toContainText(/\b24 rows/);
            await viewer.getByRole('button', { name: 'Clear', exact: true }).click();
            await expect(viewer.getByTestId('log-viewer-status')).toContainText(/\b120 rows/);

            await viewer.getByTestId('log-viewer-add-filter').click();
            await shot(page, 'phone-add-filter');
            const form = await box(page.getByTestId('log-viewer-filter-form'));
            expect.soft(form.x + form.width, 'the filter panel fits the screen').toBeLessThanOrEqual(width);
            await page.keyboard.press('Escape');

            // Table: every control of the bar on the screen.
            await viewer.getByTestId('log-viewer-view-table').click();
            await shot(page, 'phone-table');
            for (const control of await viewer.getByTestId('log-viewer-builder').locator('button:visible, input:visible').all()) {
                const b = await box(control);
                expect.soft(b.x + b.width, 'a control of the bar runs off the screen').toBeLessThanOrEqual(width);
            }
            await viewer.getByTestId('log-viewer-time-range').click();
            await shot(page, 'phone-time');
            const time = await box(page.getByTestId('log-viewer-time-panel'));
            expect.soft(time.x + time.width, 'the time panel fits the screen').toBeLessThanOrEqual(width);
            await page.keyboard.press('Escape');

            // SQL: the editor across, the schema behind Columns.
            await viewer.getByTestId('log-viewer-view-sql').click();
            await viewer.getByTestId('log-viewer-run').click();
            await expect(viewer.getByTestId('log-viewer-sql-result')).toBeVisible();
            await shot(page, 'phone-sql');
            await expect.soft(viewer.getByTestId('log-viewer-sql-schema')).toHaveCount(0);
            const editor = await box(viewer.getByTestId('log-viewer-sql'));
            expect.soft(editor.width, 'the editor spans the window').toBeGreaterThan(width - 40);
            await viewer.getByTestId('log-viewer-sql-schema-toggle').click();
            await expect.soft(viewer.getByTestId('log-viewer-sql-schema')).toBeVisible();
            await shot(page, 'phone-sql-columns');
            expect.soft(await overflow(), 'nothing scrolls sideways').toBeLessThanOrEqual(0);

            // A small tablet held upright (iPad mini, 744px) also gets the whole screen, so it gets
            // the phone layout too, not the desktop one squeezed into the sheet.
            await page.setViewportSize({ width: 744, height: 1133 });
            await viewer.getByTestId('log-viewer-view-events').click();
            await expect.soft(page.locator('.p-dialog.sv-log-window')).toHaveCSS('width', '744px');
            await expect.soft(viewer.getByTestId('log-viewer-fields-toggle')).toBeVisible();
            await expect.soft(viewer.getByTestId('log-viewer-fields')).toHaveCount(0);
        });

    test('[1280] a desktop keeps the sidebar and the schema beside the rows and the editor',
        async ({ page, mockBackend, openSeeded }) => {
            const viewer = await openLogs(page, DESKTOP_VIEWPORT, mockBackend, openSeeded);

            await viewer.getByTestId('log-viewer-view-events').click();
            await shot(page, 'desktop-events');
            const fields = await box(viewer.getByTestId('log-viewer-fields'));
            const rows = await box(viewer.getByTestId('log-viewer-table'));
            expect.soft(rows.x, 'the rows beside the sidebar').toBeGreaterThan(fields.x + fields.width);
            await expect.soft(viewer.getByTestId('log-viewer-fields-toggle')).toHaveCount(0);
            const row = viewer.getByTestId('log-viewer-row').first();
            const time = await box(row.getByTestId('log-viewer-time'));
            const summary = await box(row.getByTestId('log-viewer-summary'));
            expect.soft(summary.y, 'the summary on the time\'s line').toBe(time.y);

            await viewer.getByTestId('log-viewer-view-sql').click();
            await shot(page, 'desktop-sql');
            const schema = await box(viewer.getByTestId('log-viewer-sql-schema'));
            const editor = await box(viewer.getByTestId('log-viewer-sql'));
            expect.soft(editor.x, 'the editor beside the schema').toBeGreaterThan(schema.x + schema.width);
            await expect.soft(viewer.getByTestId('log-viewer-sql-schema-toggle')).toHaveCount(0);

            // Resized and moved on the desktop, then the screen narrows: PrimeNG's inline size and
            // place give way to the sheet.
            const sheet = page.locator('.p-dialog.sv-log-window');
            await dragBy(page, sheet.locator('.p-resizable-handle'), -300, -100);
            await dragBy(page, sheet.locator('.p-dialog-title'), 80, 40);
            const moved = await box(sheet);
            expect.soft(moved.width, 'the resize took').toBeLessThan(DESKTOP_VIEWPORT.width * 0.95 - 100);
            await page.setViewportSize(PHONE_VIEWPORT);
            await expect.soft(sheet).toHaveCSS('width', `${PHONE_VIEWPORT.width}px`);
            expect.soft(await box(sheet), 'the sheet fills the phone').toEqual({ x: 0, y: 0, ...PHONE_VIEWPORT });
        });
});
