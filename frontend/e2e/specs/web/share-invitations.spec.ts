import { test, expect } from '../../fixtures/web';

// The receiving flag is off in every packaged environment, so this recipient flow only
// runs on chromium-web, which is where the mock backend serving these routes lives.

test.describe('share invitations — recipient', () => {

    test('an invitation appears, showing who shared and what', async ({ page, mockBackend }) => {
        mockBackend.pendingInvitations.push({
            connectionId: 'c1', ownerEmail: 'alice@acme.io', connectionName: 'Acme production',
            scopes: [{ shareId: 's1', bucket: 'media', keyPrefix: 'reports/', permission: 'READ' }],
        });
        await page.goto('/s3-connections');

        const card = page.getByTestId('share-invitation-card');
        await expect(card).toHaveCount(1);
        await expect.soft(card).toContainText('Acme production');
        await expect.soft(card).toContainText('alice@acme.io');
        await expect.soft(card).toContainText('s3://media/reports/');
        await expect.soft(card).toContainText('Read only');
    });

    test('accepting moves it into the "Shared with me" table', async ({ page, mockBackend }) => {
        mockBackend.pendingInvitations.push({
            connectionId: 'c1', ownerEmail: 'alice@acme.io', connectionName: 'Acme production',
            scopes: [{ shareId: 's1', bucket: 'media', keyPrefix: 'reports/', permission: 'READ' }],
        });
        await page.goto('/s3-connections');

        await page.getByTestId('share-invitation-accept').click();

        await expect(page.getByTestId('share-invitation-card')).toHaveCount(0);
        expect(mockBackend.pendingInvitations).toHaveLength(0);
        // The DOM alone would look the same if the row had merely been dropped client-side.
        expect(mockBackend.sharedConnections).toHaveLength(1);

        await page.getByRole('tab', { name: /Shared with me/ }).click();
        const row = page.getByTestId('shared-connection-row');
        await expect(row).toHaveCount(1);
        await expect.soft(row).toContainText('Acme production');
        await expect.soft(row).toContainText('alice@acme.io');
    });

    test('declining removes it', async ({ page, mockBackend }) => {
        mockBackend.pendingInvitations.push({
            connectionId: 'c1', ownerEmail: 'alice@acme.io', connectionName: 'Acme production',
            scopes: [{ shareId: 's1', bucket: 'media', keyPrefix: 'reports/', permission: 'READ' }],
        });
        await page.goto('/s3-connections');

        await page.getByTestId('share-invitation-decline').click();
        await page.getByRole('button', { name: 'Yes' }).click();

        await expect(page.getByTestId('share-invitation-card')).toHaveCount(0);
        expect(mockBackend.pendingInvitations).toHaveLength(0);
    });

    test('leaving an accepted connection removes it', async ({ page, mockBackend }) => {
        mockBackend.seedSharedConnection({
            connectionId: 'c2', connectionName: 'Marketing assets',
            owned: false, ownerEmail: 'anna@acme.io', permission: 'READ', bucketPath: 'media/marketing/',
            scopes: [{ shareId: 's2', bucket: 'media', keyPrefix: 'marketing/', permission: 'READ' }],
        });
        await page.goto('/s3-connections');

        await page.getByRole('tab', { name: /Shared with me/ }).click();
        await expect(page.getByTestId('shared-connection-row')).toHaveCount(1);

        await page.getByTestId('shared-connection-leave').click();
        await page.getByRole('button', { name: 'Yes' }).click();

        await expect(page.getByTestId('shared-connection-row')).toHaveCount(0);
        expect(mockBackend.sharedConnections).toHaveLength(0);
    });
});
