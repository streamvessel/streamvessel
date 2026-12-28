import { test, expect, MOCK_CONNECTION } from '../../fixtures/web';
import { sel } from '../../helpers/selectors';
import { openExplorerView } from '../../helpers/explorer';
import { expectDiffInWorker, watchMonacoWorkers } from '../../helpers/monaco-workers';

/**
 * On web the text viewer reads a file through the backend (`GET /be/api/s3/object/content`), not
 * from a presigned link. Before the mock served that route, the dev server's fallback answered it
 * with the app's own index.html, and the viewer showed that instead of the file.
 */
const FILES: Record<string, string> = {
    'notes.md': '# Release notes\n\nSome `inline code` and a list:\n\n- first\n- second\n',
    'config.json': '{\n  "name": "demo",\n  "enabled": true\n}\n',
    'prices.csv': 'item;price\n"Pear, green";"1,20"\nFig;3\n',
};

test.beforeEach(async ({ page, mockBackend }) => {
    const connectionId = mockBackend.seedConnection({ ...MOCK_CONNECTION, connectionName: 'text' }).connectionId!;
    mockBackend.setBuckets(connectionId, ['mock-bucket']);
    mockBackend.seedListing(connectionId, 'mock-bucket', '', Object.entries(FILES).map(([key, body]) =>
        ({ bucket: 'mock-bucket', key, size: body.length, lastModified: '2026-01-01T00:00:00Z' })));
    for (const [key, body] of Object.entries(FILES)) {
        mockBackend.seedObjectContent(connectionId, 'mock-bucket', key, body);
    }
    await page.goto(`/s3-explorer?open=${connectionId}`);
    await openExplorerView(page);
});

test('a Markdown file opens rendered, from the backend\'s read of it', async ({ page }) => {
    await page.locator(sel.feRow('notes.md')).dispatchEvent('dblclick');

    const preview = page.getByTestId('markdown-preview');
    await expect(preview.getByRole('heading', { name: 'Release notes' })).toBeVisible({ timeout: 20_000 });
    await expect.soft(preview.locator('code')).toHaveText('inline code');
    await expect.soft(preview.locator('li')).toHaveText(['first', 'second']);
});

test('a JSON file opens in the editor with its own text', async ({ page }) => {
    await page.locator(sel.feRow('config.json')).dispatchEvent('dblclick');

    const editor = page.locator('.monaco-editor').first();
    await expect(editor).toContainText('"enabled": true', { timeout: 20_000 });
    await expect.soft(editor).not.toContainText('<!doctype html>');
});

test('Monaco\'s diff runs in a worker of the app\'s own', async ({ page }) => {
    const watch = watchMonacoWorkers(page);
    await page.locator(sel.feRow('config.json')).dispatchEvent('dblclick');
    await expect(page.locator('.monaco-editor').first()).toContainText('"enabled": true', { timeout: 20_000 });

    await expectDiffInWorker(page, watch);
});

test('a CSV file opens as a table, and Text shows it in the editor', async ({ page }) => {
    await page.locator(sel.feRow('prices.csv')).dispatchEvent('dblclick');

    const table = page.getByTestId('csv-table');
    await expect(table.locator('thead th')).toHaveText(['', 'item', 'price'], { timeout: 20_000 });
    await expect.soft(table.locator('tbody tr').first().locator('td')).toHaveText(['2', 'Pear, green', '1,20']);

    await page.getByTestId('editor-mode-text').click();
    await expect(page.locator('.monaco-editor').first()).toContainText('"Pear, green"');
    await expect.soft(table).toBeHidden();
});
