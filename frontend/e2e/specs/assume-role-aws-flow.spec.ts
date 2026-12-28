import { test, expect } from '../fixtures/extension';
import { sel, rowByName } from '../helpers/selectors';
import {
    clickSave,
    clickTestConnection,
    fillConnectionForm,
    openNewConnectionDialog,
    validMinistackValues,
} from '../helpers/connection-dialog';
import {
    MINISTACK_DEFAULT_BUCKET,
    MINISTACK_ROLE_ARN,
} from '../fixtures/ministack';

test.describe('Assume Role — AWS mode end-to-end (host-resolver-rules → MiniStack)', () => {
    test('the Test Connection button succeeds when *.amazonaws.com routes to MiniStack', async ({ extensionPage }) => {
        const name = 'assume-role-aws';

        await openNewConnectionDialog(extensionPage);
        // Endpoint is the AWS hostname. Chromium's host-resolver-rules in this
        // project rewrites s3.amazonaws.com and sts.amazonaws.com to MiniStack's derived port
        // at the network layer.
        //
        // We use http:// prefix on the endpoint so buildServiceUrl produces an HTTP
        // URL. StsService.defaultStsEndpoint() mirrors the scheme when no explicit
        // stsEndpoint is provided, so both S3 and STS calls go over HTTP — matching
        // MiniStack's HTTP-only port.
        await fillConnectionForm(extensionPage, {
            ...validMinistackValues({ name, endpoint: 'http://s3.amazonaws.com' }),
            assumeRole: true,
            roleArn: MINISTACK_ROLE_ARN,
        });

        await clickTestConnection(extensionPage);

        await expect(extensionPage.locator(sel.testPositiveIcon)).toBeVisible();
        const list = extensionPage.locator(sel.bucketList);
        await expect(list).toBeVisible();
        await expect(list).toContainText(MINISTACK_DEFAULT_BUCKET);

        await clickSave(extensionPage);
        await expect(extensionPage.locator(rowByName(name))).toBeVisible();
    });
});
