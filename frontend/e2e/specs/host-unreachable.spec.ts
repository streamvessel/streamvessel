import { expect, test } from '../fixtures/extension';
import { sel } from '../helpers/selectors';
import { clickTestConnection, fillConnectionForm, openNewConnectionDialog, validMinistackValues }
    from '../helpers/connection-dialog';

test.describe('unreachable host', () => {

    // Port 1 is on Chrome's restricted-ports list, so the fetch dies with ERR_UNSAFE_PORT
    // before a socket opens — still the TypeError the SDK layer renames to HostNameError,
    // the same path a typo'd hostname takes.
    test('explains an unreachable endpoint and offers to open it', async ({ extensionPage }) => {
        await openNewConnectionDialog(extensionPage);
        await fillConnectionForm(extensionPage,
            validMinistackValues({ endpoint: '127.0.0.1:1' }));
        await clickTestConnection(extensionPage);

        await expect(extensionPage.locator(sel.hostUnreachable)).toBeVisible();
        await expect(extensionPage.locator(sel.hostUnreachable)).toContainText("couldn't reach this host");
        await expect(extensionPage.locator(sel.hostUnreachableOpen)).toContainText('127.0.0.1:1');
        // The plain failure line yields to the block.
        await expect.soft(extensionPage.locator(sel.lastFailure)).toBeHidden();
        // The test reports a failure, and lists no buckets.
        await expect.soft(extensionPage.locator(sel.testNegativeIcon)).toBeVisible();
        await expect.soft(extensionPage.locator(sel.bucketList).locator('p-table')).toHaveCount(0);
    });
});
