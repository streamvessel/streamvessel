import { expect, test } from '../fixtures/extension';
import { sel } from '../helpers/selectors';
import {
    clickTestConnection, ensureAdvancedExpanded, fillBucketPath, fillConnectionForm,
    openNewConnectionDialog, validMinistackValues,
} from '../helpers/connection-dialog';

test.describe('connection issue report', () => {

    // Not a bad secret key: MiniStack accepts invalid signatures by design, so a wrong
    // secret would PASS the test and never render the offer. A missing bucket fails and
    // returns a real XML body.
    test('sends a redacted report for a failed connection test', async ({ extensionPage }) => {
        const captured: any[] = [];
        await extensionPage.route('**/be/support/connection-report', async route => {
            captured.push(JSON.parse(route.request().postData() ?? '{}'));
            await route.fulfill({ status: 202, contentType: 'application/json', body: JSON.stringify({ reportId: 'e2e-ref-1' }) });
        });

        await openNewConnectionDialog(extensionPage);
        // ConnectionFormValues has no bucketPath — it lives behind the Advanced panel
        // and has its own helper.
        await fillConnectionForm(extensionPage, validMinistackValues());
        await ensureAdvancedExpanded(extensionPage);
        await fillBucketPath(extensionPage, 'bucket-that-does-not-exist');
        await clickTestConnection(extensionPage);

        // One failure is not enough: the offer needs two distinct ones, so the user has
        // to have actually tried something. Editing the bucket is what a stuck user does.
        await expect(extensionPage.locator(sel.lastFailure)).toBeVisible();
        await expect(extensionPage.locator(sel.reportOffer)).toBeHidden();

        await fillBucketPath(extensionPage, 'still-not-a-real-bucket');
        await clickTestConnection(extensionPage);

        await expect(extensionPage.locator(sel.reportOffer)).toBeVisible();
        await extensionPage.locator(sel.reportOpen).click();

        await extensionPage.locator('input#reportEmail').fill('e2e@example.com');
        await extensionPage.locator(sel.reportSend).click();

        await expect(extensionPage.locator(sel.reportSent)).toBeVisible();
        await expect(extensionPage.locator(sel.reportReference)).toHaveText('e2e-ref-1');

        expect(captured).toHaveLength(1);
        const body = JSON.stringify(captured[0]);
        expect(body).toContain('NoSuchBucket');
        expect(captured[0].contact.email).toBe('e2e@example.com');
        // A guard, not a proof: SigV4 never transmits the secret, so it would be absent
        // even with redaction switched off. The real evidence is the redaction unit
        // tests; this only catches a future change that starts echoing form values.
        expect(body).not.toContain(validMinistackValues().secretKey);
        // The shape must be present — that IS load-bearing.
        expect(captured[0].attempts[0].connection.secretKey.length).toBeGreaterThan(0);
    });
});
