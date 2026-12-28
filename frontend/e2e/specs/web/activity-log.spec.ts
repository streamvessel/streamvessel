import { readFile } from 'node:fs/promises';
import { expect, test, MOCK_CONNECTION, type WebMockBackend } from '../../fixtures/web';

function seed(mock: WebMockBackend, rows = 120): void {
    mock.seedConnection({ ...MOCK_CONNECTION, connectionId: 'mock-conn-1', connectionName: 'Company backups' });
    mock.mcpTokens = [
        { id: 'a1', name: 'laptop', tokenPrefix: 'svmcp_8Kj2mQxR', scope: 'READ',
            createdAt: '2026-08-01T00:00:00Z', lastUsedAt: null, expiresAt: null, revokedAt: null },
        { id: 'oauth-claude', name: 'Claude', tokenPrefix: null, kind: 'OAUTH', scope: 'FULL',
            createdAt: '2026-08-01T00:00:00Z', lastUsedAt: null, expiresAt: null, revokedAt: null },
    ] as WebMockBackend['mcpTokens'];
    mock.seedAuditLog(rows);
}

test('lists what the apps did, by name, and reads on as the reader scrolls', async ({ page, mockBackend }) => {
    seed(mockBackend);

    await page.goto('/activity-log');

    const rows = page.getByTestId('audit-log-row');
    await expect(rows).toHaveCount(50);
    await expect(rows.first().getByTestId('audit-log-app')).toHaveText('laptop');
    await expect(rows.nth(1).getByTestId('audit-log-app')).toHaveText('Claude');
    await expect(page.getByTestId('audit-log-day').first()).toHaveText('Today');

    // Only the first page is read until the reader nears its end.
    expect(mockBackend.auditLogRequests).toHaveLength(1);

    await rows.last().scrollIntoViewIfNeeded();
    await expect(rows).toHaveCount(100);
    await rows.last().scrollIntoViewIfNeeded();
    await expect(rows).toHaveCount(120);
    await expect(page.getByTestId('audit-log-end')).toBeVisible();

    // Nothing about the reader's view goes into the address.
    expect(new URL(page.url()).search).toBe('');
});

test('narrows to failed calls and says which filter is on', async ({ page, mockBackend }) => {
    seed(mockBackend);
    await page.goto('/activity-log');
    await expect(page.getByTestId('audit-log-row')).toHaveCount(50);

    await page.getByTestId('audit-log-outcome').click();
    await page.getByRole('option', { name: 'Failed' }).click();
    await page.keyboard.press('Escape');

    const tags = page.getByTestId('audit-log-outcome-tag');
    await expect(page.getByTestId('audit-log-chip')).toHaveText(['Result: Failed']);
    await expect(tags.first()).toHaveText('Failed');
    for (const tag of await tags.all()) await expect(tag).toHaveText('Failed');
    expect(mockBackend.auditLogRequests.at(-1)).toContain('outcome=ERROR');

    await page.getByTestId('audit-log-clear').click();
    await expect(page.getByTestId('audit-log-chip')).toHaveCount(0);
    await expect(page.getByTestId('audit-log-row')).toHaveCount(50);
    expect(new URL(page.url()).search).toBe('');
});

test('unfolds a row and narrows to its app from there', async ({ page, mockBackend }) => {
    seed(mockBackend);
    await page.goto('/activity-log');

    const first = page.getByTestId('audit-log-toggle').first();
    await first.click();
    await expect(first).toHaveAttribute('aria-expanded', 'true');
    const details = page.getByTestId('audit-log-details');
    await expect(details.getByTestId('audit-log-key')).toHaveText('reports/2026/q4-summary.pdf');

    await details.getByTestId('audit-log-narrow-token').click();
    await expect(page.getByTestId('audit-log-chip')).toHaveText(['App: laptop']);
    for (const app of await page.getByTestId('audit-log-app').all()) await expect(app).toHaveText('laptop');
});

test('opens a row from the keyboard on a phone', async ({ page, mockBackend }) => {
    seed(mockBackend, 12);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/activity-log');

    const first = page.getByTestId('audit-log-toggle').first();
    await expect(first).toBeVisible();
    await first.focus();
    await page.keyboard.press('Enter');

    await expect(first).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByTestId('audit-log-details')).toBeVisible();
});

test('downloads the filtered log as a CSV file', async ({ page, mockBackend }) => {
    seed(mockBackend, 12);
    await page.goto('/activity-log');
    await expect(page.getByTestId('audit-log-row')).toHaveCount(12);

    const [download] = await Promise.all([
        page.waitForEvent('download'),
        page.getByTestId('audit-log-export').click(),
    ]);

    expect(download.suggestedFilename()).toMatch(/^activity-log_\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}\.csv$/);
    const body = await readFile(await download.path(), 'utf8');
    expect(body.split('\r\n')[0]).toContain('time_utc,action,outcome');
    expect(body.trim().split('\r\n')).toHaveLength(13);
    expect(mockBackend.auditLogExports).toHaveLength(1);
});

test('says so when the server has no activity log to show', async ({ page, mockBackend }) => {
    mockBackend.auditLogEndpoints = false;

    await page.goto('/activity-log');

    await expect(page.getByTestId('audit-log-unavailable')).toBeVisible();
    await expect(page.getByTestId('audit-log-export')).toHaveCount(0);
});
