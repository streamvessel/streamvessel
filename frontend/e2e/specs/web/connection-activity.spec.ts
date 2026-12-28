import { expect, test, MOCK_CONNECTION } from '../../fixtures/web';
import { PHONE_VIEWPORT } from '../../fixtures/constants';

const CONNECTION_ID = 'mock-conn-1';

test('lists a connection\'s activity from its row, and reads on as the reader scrolls', async ({ page, mockBackend }) => {
    mockBackend.seedConnection({ ...MOCK_CONNECTION, connectionId: CONNECTION_ID, connectionName: 'Company backups' });
    mockBackend.seedActivity(CONNECTION_ID, 60);

    await page.goto('/');
    await page.getByTestId('connection-row-activity').click();

    const dialog = page.getByRole('dialog', { name: 'Activity: Company backups' });
    const rows = dialog.getByTestId('connection-activity-row');
    await expect(rows).toHaveCount(50);
    // The version is named by when it was written, as the history dialog names it; its id is the line under it.
    await expect(rows.first().getByTestId('connection-activity-what'))
        .toHaveText(/^Restored q4-summary\.pdf to the .*2026.*:00:00.* version$/);
    const detail = rows.first().getByTestId('connection-activity-detail');
    await expect(detail).toHaveText('acme-data/reports/2026/q4-summary.pdf · version 3HL4kqtJ…');
    await expect(detail).toHaveAttribute('title', 'acme-data/reports/2026/q4-summary.pdf · version 3HL4kqtJlcpXroDTDmJ.rmSpXd3dIbrHY');
    await expect(rows.first().getByTestId('connection-activity-who')).toContainText('You');
    // No AI app reaches any of these changes.
    await expect(dialog.getByTestId('connection-activity-channel')).toHaveCount(0);
    // A purge whose answer never came back says what to check.
    const unknown = rows.filter({ has: page.getByTestId('connection-activity-outcome').filter({ hasText: 'Outcome unknown' }) }).first();
    await expect(unknown.getByTestId('connection-activity-outcome-hint')).toContainText('Open the file\'s version history to check.');
    await expect(rows.nth(1).getByTestId('connection-activity-what'))
        .toHaveText('Let rita@example.com see old versions in acme-data/team/');
    expect(mockBackend.activityRequests).toHaveLength(1);

    await rows.last().scrollIntoViewIfNeeded();
    await expect(rows).toHaveCount(60);
    await expect(dialog.getByTestId('connection-activity-end')).toBeVisible();
    expect(new URLSearchParams(mockBackend.activityRequests[1]).get('before')).toBe('1011');

    // Nothing about the connection goes into the address.
    expect(new URL(page.url()).search).toBe('');
});

test('says the activity is not available when the server has no such route', async ({ page, mockBackend }) => {
    mockBackend.seedConnection({ ...MOCK_CONNECTION, connectionId: CONNECTION_ID, connectionName: 'Company backups' });
    mockBackend.activityEndpoints = false;

    await page.goto('/');
    await page.getByTestId('connection-row-activity').click();

    await expect(page.getByTestId('connection-activity-unavailable')).toBeVisible();
    await expect(page.getByTestId('connection-activity-retry')).toHaveCount(0);
});

test.describe('on a phone', () => {
    test.use({ viewport: PHONE_VIEWPORT });

    test('is a sheet the whole screen high, its day heading kept at the top of the list', async ({ page, mockBackend }) => {
        mockBackend.seedConnection({ ...MOCK_CONNECTION, connectionId: CONNECTION_ID, connectionName: 'Company backups' });
        mockBackend.seedActivity(CONNECTION_ID, 60);
        await page.goto('/');
        await page.getByTestId('connection-row-activity').click();
        const dialog = page.getByRole('dialog', { name: 'Activity: Company backups' });
        await expect(dialog.getByTestId('connection-activity-row')).toHaveCount(50);

        // Polled: the dialog grows into place as it opens.
        await expect.poll(async () => {
            const box = await dialog.boundingBox();
            return box && [Math.round(box.y), Math.round(box.height)];
        }).toEqual([0, PHONE_VIEWPORT.height]);

        const content = dialog.locator('.p-dialog-content');
        await content.evaluate(el => el.scrollTo(0, el.scrollHeight * 0.3));
        const contentTop = (await content.boundingBox())!.y;
        const headingTops = await dialog.getByTestId('connection-activity-day')
            .evaluateAll(rows => rows.map(row => row.getBoundingClientRect().top));
        expect(headingTops.some(top => Math.abs(top - contentTop) < 2)).toBe(true);
    });
});
