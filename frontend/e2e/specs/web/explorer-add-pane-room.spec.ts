import type { Page } from '@playwright/test';
import { MOCK_BUCKET, MOCK_CONNECTION, test, expect } from '../../fixtures/web';

const ADD_PANE = '[data-testid="add-pane"]';

test.use({ viewport: { width: 1920, height: 800 }, explorerView: 'explorer' });

/** For each pane: its width, its folder tree's, and the room its list has beyond what its columns need. */
const measure = (page: Page) => page.locator('app-explorer-pane').evaluateAll(panes => panes.map(pane => {
    const box = pane.getBoundingClientRect();
    const list = pane.querySelector<HTMLElement>('app-file-list')!;
    return {
        width: box.width,
        tree: pane.querySelector('.fe-splitter > .p-splitterpanel')!.getBoundingClientRect().width,
        spare: list.getBoundingClientRect().width - Number(list.dataset['neededWidth']),
    };
}));

// The new pane took half the row whatever the first one held: the first pane's folder tree shrank
// with it.
test('a new pane takes the free room and leaves the first pane as it was', async ({ page, mockBackend }) => {
    const c = mockBackend.seedConnection({ ...MOCK_CONNECTION, connectionName: 'test' });
    mockBackend.seedBucketKeys(c.connectionId!, MOCK_BUCKET, ['docs/a.txt', 'b.txt', 'c.txt']);
    await page.goto(`/s3-explorer/${c.connectionId}`);
    await expect(page.locator('app-file-list').getByText('b.txt')).toBeVisible({ timeout: 15_000 });
    // The columns are measured a moment after the rows arrive.
    await expect.poll(async () => (await measure(page))[0].spare).toBeGreaterThan(520);
    const [before] = await measure(page);

    await page.locator(ADD_PANE).click();
    await expect(page.locator('app-file-list').getByText('b.txt')).toHaveCount(2);

    await expect.poll(async () => Math.abs((await measure(page))[0].spare), 'the first list keeps what its columns need')
        .toBeLessThan(4);
    const [first, second] = await measure(page);
    expect.soft(Math.abs(first.tree - before.tree), 'the folder tree keeps its width').toBeLessThan(4);
    expect.soft(second.width, 'the new pane has a usable width').toBeGreaterThanOrEqual(520);

    // Reloaded first: what closing gives back has to survive a restart too.
    await page.reload();
    await expect(page.locator('app-file-list').getByText('b.txt')).toHaveCount(2, { timeout: 15_000 });
    await page.locator('[data-testid="pane-close"]').last().click();
    await expect(page.locator('app-explorer-pane')).toHaveCount(1);
    await expect.poll(async () => Math.abs((await measure(page))[0].tree - before.tree),
        'closing the new pane puts the folder tree back').toBeLessThan(4);
});
