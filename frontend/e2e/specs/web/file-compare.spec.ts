import type { Page } from '@playwright/test';
import { test, expect, MOCK_CONNECTION } from '../../fixtures/web';
import { sel } from '../../helpers/selectors';
import { openExplorerView } from '../../helpers/explorer';
import { watchMonacoWorkers } from '../../helpers/monaco-workers';

/**
 * Comparing two files (bucket versioning R1): Select for compare on one,
 * Compare with on the other, and the diff opens with Monaco's diff run in its worker. On web each
 * side is read through the backend, as the text viewer reads it.
 */
// Two differences, apart: a changed line, then an added one.
const OLD = '{\n  "name": "demo",\n  "count": 3,\n  "region": "eu",\n  "tier": "free",\n  "enabled": true\n}\n';
const NEW = '{\n  "name": "demo",\n  "count": 4,\n  "region": "eu",\n  "tier": "free",\n  "enabled": true,\n  "extra": 1\n}\n';
const FILES: Record<string, { body: string; lastModified: string }> = {
    'config-old.json': { body: OLD, lastModified: '2026-01-01T00:00:00Z' },
    'config-new.json': { body: NEW, lastModified: '2026-02-01T00:00:00Z' },
    'logo.png': { body: '\u0089PNG\r\n\u001a\n\u0000\u0000', lastModified: '2026-01-01T00:00:00Z' },
};

test.beforeEach(async ({ page, mockBackend }) => {
    const connectionId = mockBackend.seedConnection({ ...MOCK_CONNECTION, connectionName: 'compare' }).connectionId!;
    mockBackend.setBuckets(connectionId, ['mock-bucket']);
    mockBackend.seedListing(connectionId, 'mock-bucket', '', Object.entries(FILES).map(([key, file]) =>
        ({ bucket: 'mock-bucket', key, size: Buffer.byteLength(file.body), lastModified: file.lastModified })));
    for (const [key, file] of Object.entries(FILES)) {
        mockBackend.seedObjectContent(connectionId, 'mock-bucket', key, file.body);
    }
    await page.goto(`/s3-explorer?open=${connectionId}`);
    await openExplorerView(page);
});

async function menuOn(page: Page, name: string, entry: string): Promise<void> {
    await page.locator(sel.feRow(name)).click({ button: 'right' });
    await page.getByRole('menuitem', { name: entry }).click();
}

test('Select for compare, then Compare with, diffs the two in a worker of the app\'s own', async ({ page }) => {
    const watch = watchMonacoWorkers(page);
    await menuOn(page, 'config-old.json', 'Select for compare');
    await menuOn(page, 'config-new.json', 'Compare with \'config-old.json\'');

    const diff = page.getByTestId('file-diff');
    await expect(diff.getByTestId('compare-left-name')).toHaveText('config-old.json');
    await expect(diff.getByTestId('compare-right-name')).toHaveText('config-new.json');
    await expect(diff.getByTestId('compare-position')).toHaveText('Difference 1 of 2', { timeout: 20_000 });
    await expect(diff.locator('.sv-diff-changed-line').first()).toBeVisible();

    await diff.getByTestId('compare-next').click();
    await expect.soft(diff.getByTestId('compare-position')).toHaveText('Difference 2 of 2');
    await page.keyboard.press('Shift+Alt+F5');
    await expect.soft(diff.getByTestId('compare-position')).toHaveText('Difference 1 of 2');

    await diff.getByTestId('compare-swap').click();
    await expect.soft(diff.getByTestId('compare-left-name')).toHaveText('config-new.json');

    expect(watch.workers.length).toBeGreaterThan(0);
    expect(watch.workers.filter(url => url.startsWith('blob:'))).toEqual([]);
    expect(watch.fallbacks).toEqual([]);

    await page.keyboard.press('Escape');
    await expect(diff).toBeHidden();
});

test('two files selected together compare from the toolbar, the older on the left', async ({ page }) => {
    await page.locator(sel.feRow('config-new.json')).click();
    await page.locator(sel.feRow('config-old.json')).click({ modifiers: ['ControlOrMeta'] });
    await page.getByTestId('action-compare').click();

    const diff = page.getByTestId('file-diff');
    await expect(diff.getByTestId('compare-left-name')).toHaveText('config-old.json');
    await expect(diff.getByTestId('compare-right-name')).toHaveText('config-new.json');
    await expect(diff.getByTestId('compare-position')).toHaveText('Difference 1 of 2', { timeout: 20_000 });
});

test('a file that is not text gets the card, which reads both before it says they differ', async ({ page }) => {
    await menuOn(page, 'logo.png', 'Select for compare');
    await menuOn(page, 'config-old.json', 'Compare with \'logo.png\'');

    const card = page.getByTestId('compare-card');
    await expect(card.getByTestId('compare-verdict')).toHaveText('Contents differ', { timeout: 20_000 });
    await expect.soft(card.getByTestId('compare-card-left').getByTestId('compare-card-note')).toHaveText('Not text');
});
