import { test, expect } from '../../fixtures/web';
import { sel, rowByName } from '../../helpers/selectors';
import { pickConnectionType } from '../../helpers/connection-dialog';

// Web mode uses S3ConnectionComponent (cloud). It shares the provider tiles and the
// button test ids with the extension's S3LocalConnectionComponent, but has no region or
// path-style field, so the steps stay inline rather than reaching for the
// extension-shaped helpers in connection-dialog.ts.
test.describe('web connection create (mocked backend)', () => {
    test('opens the dialog, tests, saves, and the new row appears', async ({ page, mockBackend }) => {
        await page.goto('/s3-connections');

        // The web app saves only to the account, so the S3 tile opens the form directly.
        await pickConnectionType(page, 's3');
        await expect(page.locator(sel.nameInput)).toBeVisible();

        // AWS is the default, and its global endpoint needs no field.
        await expect(page.locator(sel.providerTileAws)).toHaveAttribute('aria-pressed', 'true');
        await expect(page.locator(sel.serviceEndpointInput)).toBeHidden();
        await page.locator(sel.providerTileOther).click();

        await page.locator(sel.nameInput).fill('mock-connection');
        await page.locator(sel.serviceEndpointInput).fill('https://s3.example.com');
        await page.locator(sel.accessKeyInput).fill('AKIAEXAMPLE');
        await page.locator(sel.secretKeyInput).fill('mockSecretKey1234');

        await page.locator(sel.testButton).click();
        await expect(page.locator(sel.testPositiveIcon)).toBeVisible();

        await page.locator(sel.saveButton).click();

        await expect(page.locator(rowByName('mock-connection'))).toBeVisible();
        expect(mockBackend.connections.map(c => c.connectionName)).toContain('mock-connection');

        // The mock must assign an id the way the real backend does: the create
        // payload carries connectionId: null, and a stored null makes the
        // connection unreachable at /s3-explorer/:id.
        const created = mockBackend.connections.find(c => c.connectionName === 'mock-connection');
        expect(created?.connectionId).toBeTruthy();
    });
});
