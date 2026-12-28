import type { Page } from '@playwright/test';
import { test, expect, MOCK_BUCKET, MOCK_CONNECTION, type WebMockBackend } from '../../fixtures/web';
import { openExplorerView } from '../../helpers/explorer';
import { sel } from '../../helpers/selectors';

// What the unit specs cannot see: SvModule's CUSTOM_ELEMENTS_SCHEMA renders an unregistered
// panel as nothing with every spec green, and the dialog, its guards and the router only meet
// here. Each test walks one way in to the Share dialog's AI apps panel.

const CONNECTION = { ...MOCK_CONNECTION, connectionName: 'prod-s3', owned: true };

test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

/** One account connection with a `docs/` folder, opened from the Connections page so Back is the router's. */
async function openExplorer(page: Page, mockBackend: WebMockBackend): Promise<string> {
    const connectionId = mockBackend.seedConnection(CONNECTION).connectionId!;
    mockBackend.seedBucketKeys(connectionId, MOCK_BUCKET, ['docs/readme.txt', 'notes.txt']);
    await page.goto('/s3-connections');
    await page.getByTestId('connection-row-open').click();
    await openExplorerView(page);
    await expect(page.locator(sel.feRow('docs'))).toBeVisible({ timeout: 15_000 });
    return connectionId;
}

/** The item menu's "Use with AI apps…" on the `docs` folder, then a key. */
async function createKeyForDocs(page: Page): Promise<void> {
    await page.locator(sel.feRow('docs')).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Use with AI apps…' }).click();
    await expect(page.getByTestId('ai-panel')).toBeVisible();
    await page.getByTestId('ai-create').click();
    await expect(page.getByTestId('ai-created-key')).toHaveText('svmcp_e2e_secret');
}

test.describe('Share with AI apps (mocked backend)', () => {

    test('Back asks while the key is uncopied, and staying keeps the page and the history', async ({ page, mockBackend }) => {
        const connectionId = await openExplorer(page, mockBackend);
        await createKeyForDocs(page);
        expect.soft(mockBackend.mcpTokenRequests.at(-1)).toMatchObject({
            scopes: [{ connectionId, bucket: MOCK_BUCKET, keyPrefix: 'docs/' }],
        });

        await page.evaluate(() => history.back());
        await expect(page.getByTestId('ai-leave-confirm')).toContainText('leaving this page');
        await page.getByTestId('ai-leave-back').click();
        await expect(page).toHaveURL(/\/s3-explorer/);
        await expect(page.getByTestId('ai-created-key')).toBeVisible();

        // The entry Back was refused is still there: leaving anyway reaches it.
        await page.evaluate(() => history.back());
        await page.getByTestId('ai-leave-anyway').click();
        await expect(page).toHaveURL(/\/s3-connections/);
        await expect(page.getByTestId('share-dialog')).toHaveCount(0);
    });

    test('a connection\'s Share… asks Where, and an app that signs in finds the place on its consent screen',
        async ({ page, mockBackend }) => {
            const connectionId = mockBackend.seedConnection(CONNECTION).connectionId!;
            mockBackend.setBuckets(connectionId, [MOCK_BUCKET, 'archive']);
            await page.goto('/s3-connections');

            await page.getByTestId('connection-row-share').click();
            await page.getByTestId('share-method-ai').click();
            await expect(page.getByTestId('ai-panel')).toBeVisible();
            await expect(page.getByTestId('share-where-select')).toContainText('Whole connection');
            await expect.soft(page.getByTestId('ai-create')).toContainText('Create key for this connection');
            await page.getByTestId('share-where-select').click();
            await page.locator(sel.dropdownPanel).getByRole('option', { name: MOCK_BUCKET, exact: true }).click();
            await expect(page.locator(sel.dropdownPanel)).toHaveCount(0);

            await page.getByTestId('ai-app-picker').click();
            await page.getByTestId('ai-app-option-claude-ai').click();
            await page.getByTestId('ai-suggest').click();
            await expect(page.getByTestId('ai-hinted')).toBeVisible();
            expect(mockBackend.suggestedPlace).toEqual({ connectionId, bucket: MOCK_BUCKET });
            await page.keyboard.press('Escape');

            // What Claude.ai's sign-in reaches: the server's authorize hand-off to the consent screen.
            await page.goto('/mcp/connect?client_id=e2e-client&state=s1&scope=files%3Alist%20files%3Aread');
            const suggested = page.getByTestId('mcp-consent-suggested');
            await expect(suggested).toContainText('Suggested from the explorer');
            await expect.soft(suggested).toContainText(MOCK_BUCKET);
        });
});
