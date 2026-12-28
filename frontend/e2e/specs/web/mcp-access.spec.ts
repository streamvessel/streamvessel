import { expect, test, MOCK_CONNECTION } from '../../fixtures/web';

test('mints a token and shows the plaintext exactly once', async ({ page, mockBackend }) => {
    await page.goto('/mcp');

    await expect(page.getByTestId('mcp-token-list')).toBeVisible();
    await expect(page.getByTestId('mcp-heading')).toHaveText('AI apps');

    await page.getByTestId('mcp-new-token').click();
    await page.locator('#mcp-token-name').fill('e2e');
    await page.getByTestId('mcp-create-submit').click();

    await expect(page.getByTestId('mcp-revealed-token')).toContainText('svmcp_e2e_secret');
    await expect(page.getByTestId('mcp-snippet-claude-code')).toContainText('svmcp_e2e_secret');

    await expect(page.getByTestId('mcp-revealed-token')).toHaveCount(1);
    await expect(page.getByTestId('mcp-server-url')).toHaveCount(1);

    // The server reads an omitted expiry as 90 days, so the dialog always names one and says it back.
    expect(Date.parse((mockBackend.mcpTokenRequests.at(-1) as { expiresAt: string }).expiresAt))
        .toBeGreaterThan(Date.now());
    await expect(page.getByTestId('mcp-new-token-expiry')).toContainText('It stops working on');
});

test('limits a token to a folder picked from the connection\'s own buckets', async ({ page, mockBackend }) => {
    const connectionId = mockBackend.seedConnection({ ...MOCK_CONNECTION, connectionName: 'prod' }).connectionId!;
    mockBackend.setBuckets(connectionId, ['media', 'logs']);
    mockBackend.seedListing(connectionId, 'media', '', [
        { bucket: 'media', key: 'team/', size: 0, lastModified: '2026-09-01T00:00:00Z' },
    ]);

    await page.goto('/mcp');
    await page.getByTestId('mcp-new-token').click();
    await page.locator('#mcp-token-name').fill('scoped');
    await page.getByTestId('mcp-reach').getByText('Only these').click();

    const row = page.getByTestId('mcp-scope-row');
    await row.getByTestId('mcp-scope-connection').click();
    await page.getByRole('option', { name: 'prod' }).click();
    await row.getByTestId('mcp-scope-bucket').click();
    await page.getByRole('option', { name: 'media' }).click();
    await page.locator('#mcp-scope-prefix-0').click();
    await page.getByRole('option', { name: 'team/' }).click();

    await page.getByTestId('mcp-create-submit').click();
    await expect(page.getByTestId('mcp-revealed-token')).toContainText('svmcp_e2e_secret');

    expect(mockBackend.mcpTokenRequests.at(-1)).toMatchObject({
        name: 'scoped',
        scopes: [{ connectionId, bucket: 'media', keyPrefix: 'team/' }],
    });
});

test('shows where each token reaches', async ({ page, mockBackend }) => {
    const connectionId = mockBackend.seedConnection({ ...MOCK_CONNECTION, connectionName: 'prod' }).connectionId!;
    mockBackend.mcpTokens = [
        { ...mockBackend.mcpTokens[0] },
        {
            ...mockBackend.mcpTokens[0], id: 'a3', name: 'scoped',
            scopes: [{ connectionId, bucket: 'media', keyPrefix: 'team/' }],
        },
    ];

    await page.goto('/mcp');

    const reach = page.getByTestId('mcp-token-reach');
    await expect(reach.nth(0)).toHaveText('All connections');
    await expect(reach.nth(1)).toHaveText('prod — s3://media/team/');
});
