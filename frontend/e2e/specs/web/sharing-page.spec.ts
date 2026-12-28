import { expect, test, type MockConnectionShare, type WebMockBackend } from '../../fixtures/web';
import { sel } from '../../helpers/selectors';

const grant = (over: Partial<MockConnectionShare>): MockConnectionShare => ({
    shareId: 's1', connectionId: 'c1', recipientEmail: 'bob@acme.io',
    bucket: 'media', keyPrefix: '', permission: 'READ',
    createdAt: '2026-08-26T10:00:00Z', notifiedAt: null, notifyStatus: 'PENDING',
    acceptedAt: null,
    ...over,
});

// bob holds a grant on both connections, so a person filter has something to pull across.
function seedGrants(mockBackend: WebMockBackend): void {
    mockBackend.seedConnection({ connectionId: 'c1', connectionName: 'Acme production' });
    mockBackend.seedConnection({ connectionId: 'c2', connectionName: 'Beta staging' });
    mockBackend.shares.push(
        grant({ shareId: 's1', keyPrefix: 'reports/' }),
        grant({ shareId: 's2', recipientEmail: 'ann@acme.io', permission: 'WRITE' }),
        grant({ shareId: 's3', connectionId: 'c2', bucket: '', permission: 'FULL' }),
        grant({ shareId: 's4', connectionId: 'c2', recipientEmail: 'dave@acme.io', bucket: 'logs' }),
    );
}

test.describe('sharing page', () => {

    test('is reachable from the S3 nav group and opens the share dialog', async ({ page, mockBackend }) => {
        mockBackend.seedConnection({ connectionId: 'c1', connectionName: 'Acme production' });
        await page.goto('/sharing');

        await expect(page.getByTestId('sharing-heading')).toBeVisible();
        await expect(page.locator('.layout-menu').getByRole('link', { name: 'Shared access' })).toBeVisible();

        await page.getByTestId('sharing-share-connection').click();

        // Proves the module injector resolves ManageAccessDialogService for a standalone
        // component lazily loaded from SV_ROUTES.
        await expect(page.getByTestId('share-email')).toBeVisible();
    });

    test('lists every grant across every connection, led by the connection it is on', async ({ page, mockBackend }) => {
        seedGrants(mockBackend);
        await page.goto('/sharing');

        await expect(page.getByTestId('share-row')).toHaveCount(4);

        await expect.soft(page.getByRole('columnheader'))
            .toHaveText(['', 'Connection', 'Recipient', 'Access', 'Granted', 'Revoke']);
        await expect.soft(page.getByTestId('share-row-connection')).toHaveText(
            ['Acme production', 'Acme production', 'Beta staging', 'Beta staging']);
        await expect.soft(page.getByTestId('share-row-person')).toHaveText(
            ['ann@acme.io', 'bob@acme.io', 'bob@acme.io', 'dave@acme.io']);
        await expect.soft(page.getByTestId('sharing-count')).toHaveText('4 grants');

        const connections = page.getByTestId('share-row-connection');
        await expect.soft(connections.nth(0)).not.toHaveClass(/share-connection-dim/);
        await expect.soft(connections.nth(1)).toHaveClass(/share-connection-dim/);
        await expect.soft(connections.nth(2)).not.toHaveClass(/share-connection-dim/);
        await expect.soft(connections.nth(3)).toHaveClass(/share-connection-dim/);
    });

    test('narrows to what is typed, and counts what is on show against the whole', async ({ page, mockBackend }) => {
        seedGrants(mockBackend);
        await page.goto('/sharing');
        await expect(page.getByTestId('share-row')).toHaveCount(4);

        await page.locator('#sharing-filter').fill('beta');
        await expect(page.getByTestId('share-row')).toHaveCount(2);
        await expect.soft(page.getByTestId('share-row-person')).toHaveText(
            ['bob@acme.io', 'dave@acme.io']);
        await expect.soft(page.getByTestId('sharing-count')).toHaveText('2 of 4 grants');

        await page.locator('#sharing-filter').fill('nobody');
        await expect(page.getByTestId('sharing-no-matches')).toBeVisible();
        // Nothing matching is not the same as nothing shared, and the page must not say so.
        await expect.soft(page.getByTestId('sharing-empty-state')).toHaveCount(0);
        await expect.soft(page.getByTestId('sharing-count')).toHaveText('0 of 4 grants');

        await page.getByTestId('sharing-clear-filter').click();
        await expect(page.getByTestId('share-row')).toHaveCount(4);
        await expect.soft(page.locator('#sharing-filter')).toHaveValue('');
        await expect.soft(page.getByTestId('sharing-count')).toHaveText('4 grants');
    });

    test('picking a person pulls in their grants on the other connections too', async ({ page, mockBackend }) => {
        seedGrants(mockBackend);
        await page.goto('/sharing');
        await expect(page.getByTestId('share-row')).toHaveCount(4);

        // Scoped to the panel, per e2e/helpers/explorer.ts: PrimeNG keeps a panel alive through
        // its close animation, so an unscoped option locator can match two panels at once.
        const panel = page.locator(sel.dropdownPanel);
        await page.getByTestId('sharing-connection-filter').click();
        await expect(panel).toHaveCount(1);
        await panel.getByRole('option', { name: 'Acme production', exact: true }).click();
        await expect(page.getByTestId('share-row')).toHaveCount(2);

        await page.getByTestId('share-row-person').filter({ hasText: 'bob@acme.io' }).click();

        await expect(page.getByTestId('share-row')).toHaveCount(2);
        // Both connections, so the connection filter really was dropped rather than just re-counted.
        await expect.soft(page.getByTestId('share-row-connection')).toHaveText(
            ['Acme production', 'Beta staging']);
        await expect.soft(page.locator('#sharing-filter')).toHaveValue('bob@acme.io');
        await expect.soft(page.getByTestId('sharing-count')).toHaveText('2 of 4 grants');

        await expect(page).toHaveURL(/email=bob/);
        const params = new URL(page.url()).searchParams;
        expect.soft(params.get('email')).toBe('bob@acme.io');
        expect.soft(params.get('connection')).toBeNull();
    });

    test('revokes a whole selection once the confirmation naming it is accepted', async ({ page, mockBackend }) => {
        seedGrants(mockBackend);
        await page.goto('/sharing');
        await expect(page.getByTestId('share-row')).toHaveCount(4);

        await page.getByTestId('share-select-all').locator('.p-checkbox-input').click();
        await expect(page.getByTestId('sharing-bulk-bar')).toBeVisible();
        await expect.soft(page.getByTestId('sharing-bulk-count')).toHaveText('4 grants selected');

        await page.getByTestId('sharing-bulk-revoke').click();
        const dialog = page.locator(sel.confirmDialog);
        await expect(dialog).toBeVisible();
        await expect.soft(dialog).toContainText('This revokes 4 grants');
        await expect.soft(dialog).toContainText('Acme production');
        await expect.soft(dialog).toContainText('Beta staging');
        await expect.soft(dialog).toContainText('ann@acme.io');
        await expect.soft(dialog).toContainText('dave@acme.io');

        await dialog.getByRole('button', { name: 'Revoke 4 grants' }).click();

        await expect(page.getByTestId('sharing-empty-state')).toBeVisible();
        await expect.soft(page.getByTestId('share-row')).toHaveCount(0);
        await expect.soft(page.getByTestId('sharing-bulk-bar')).toHaveCount(0);
        // The DOM alone would look the same if the rows had merely been dropped client-side.
        expect(mockBackend.shares).toHaveLength(0);
    });

    test('opens filtered to whoever the link names', async ({ page, mockBackend }) => {
        seedGrants(mockBackend);
        await page.goto('/sharing?email=bob%40acme.io');

        await expect(page.getByTestId('share-row')).toHaveCount(2);
        await expect.soft(page.getByTestId('share-row-person')).toHaveText(
            ['bob@acme.io', 'bob@acme.io']);
        await expect.soft(page.locator('#sharing-filter')).toHaveValue('bob@acme.io');
        await expect.soft(page.getByTestId('sharing-count')).toHaveText('2 of 4 grants');

        await page.goto('/sharing?connection=gone');

        await expect(page.getByTestId('sharing-unknown-connection')).toBeVisible();
        await expect.soft(page.getByTestId('share-row')).toHaveCount(0);
        await expect.soft(page.getByTestId('sharing-count')).toHaveText('0 of 4 grants');
    });
});
