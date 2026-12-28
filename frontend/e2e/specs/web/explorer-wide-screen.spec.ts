import { MOCK_BUCKET, MOCK_CONNECTION, test, expect } from '../../fixtures/web';
import { sel } from '../../helpers/selectors';

const CONN = { ...MOCK_CONNECTION, connectionName: 'test' };
const ADD_PANE = '[data-testid="add-pane"]';

test.use({ explorerView: 'explorer' });

const mainWidth = (page: import('@playwright/test').Page) =>
    page.locator('.layout-main').evaluate(el => el.getBoundingClientRect().width);

// From 1960px up the page width is pinned to 1504px, which holds two 520px panes. The
// explorer is exempt, or a bigger screen offers fewer panes than a 1700px window.
test('a wide screen offers a third pane', async ({ page, mockBackend }) => {
    await page.setViewportSize({ width: 1960, height: 1000 });
    const c = mockBackend.seedConnection(CONN);
    mockBackend.seedBucketKeys(c.connectionId!, MOCK_BUCKET, ['a.txt']);
    await page.goto(`/s3-explorer/${c.connectionId}`);
    await expect(page.locator(sel.feFileList)).toBeVisible({ timeout: 15_000 });
    await page.locator(ADD_PANE).click();
    await expect(page.locator('app-explorer-pane')).toHaveCount(2);

    // The shell re-measures its row on resize, so one load covers every width.
    for (const width of [1960, 2400, 2560]) {
        await page.setViewportSize({ width, height: 1000 });
        await expect.poll(() => mainWidth(page), `${width}px: not held to 1504px`)
            .toBeGreaterThan(1504);
        await expect.soft(page.locator(ADD_PANE), `${width}px: a third pane fits`).toBeVisible();
    }
});

test('other pages keep the 1504px width on a wide screen', async ({ page, mockBackend }) => {
    await page.setViewportSize({ width: 2560, height: 1000 });
    mockBackend.seedConnection(CONN);
    await page.goto('/');
    await expect(page.locator('app-s3-connections')).toBeVisible({ timeout: 15_000 });
    await expect.poll(() => mainWidth(page)).toBe(1504);
});
