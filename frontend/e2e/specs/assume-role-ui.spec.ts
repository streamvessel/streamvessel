import { test, expect } from '../fixtures/extension';
import { sel } from '../helpers/selectors';
import {
    clickTestConnection,
    fillConnectionForm,
    openNewConnectionDialog,
} from '../helpers/connection-dialog';
import {
    MINISTACK_ACCESS_KEY,
    MINISTACK_DEFAULT_BUCKET,
    MINISTACK_ENDPOINT,
    MINISTACK_REGION,
    MINISTACK_ROLE_ARN,
    MINISTACK_SECRET_KEY,
} from '../fixtures/ministack';

test.describe('Assume Role — provider-first UI (extension mode, MiniStack backend)', () => {
    // The switch, its fields, a provider change and a saved role are drawn in
    // s3-local-connection.component.spec.ts; this is the one that needs a real STS.
    //
    // MinIO answers STS at its own endpoint, and so does MiniStack: with the STS field left
    // blank, the AssumeRole call must go to the service endpoint, not to sts.amazonaws.com.
    test('MinIO: assume role with a blank STS endpoint asks the service endpoint', async ({ extensionPage }) => {
        await openNewConnectionDialog(extensionPage, 'minio');
        await fillConnectionForm(extensionPage, {
            name: 'minio assume-role',
            accessKey: MINISTACK_ACCESS_KEY,
            secretKey: MINISTACK_SECRET_KEY,
            endpoint: MINISTACK_ENDPOINT,
            region: MINISTACK_REGION,
            assumeRole: true,
        });
        await expect.soft(extensionPage.locator(sel.stsEndpointInput)).toBeVisible();
        // MiniStack checks the role it is asked for; MinIO would take none.
        await extensionPage.locator(sel.roleArnInput).fill(MINISTACK_ROLE_ARN);

        const assumeRole = extensionPage.waitForRequest(r => (r.postData() ?? '').includes('Action=AssumeRole'));
        await clickTestConnection(extensionPage);

        const request = await assumeRole;
        expect(new URL(request.url()).origin).toBe(new URL(MINISTACK_ENDPOINT).origin);
        expect((await request.response())?.status(), 'AssumeRole status').toBe(200);
        await expect(extensionPage.locator(sel.testPositiveIcon)).toBeVisible({ timeout: 20_000 });
        await expect(extensionPage.locator(sel.bucketList)).toContainText(MINISTACK_DEFAULT_BUCKET);
    });
});
