import filesize from 'filesize';
import { test, expect } from '../fixtures/extension';
import { clearBucket, resetBucketWith } from '../helpers/s3';
import { MINISTACK_DEFAULT_BUCKET } from '../fixtures/ministack';
import { sel, rowByName } from '../helpers/selectors';
import { clickSave, fillConnectionForm, openNewConnectionDialog, validMinistackValues } from '../helpers/connection-dialog';
import { dismissToasts } from '../helpers/toast';

// MiniStack is where the arithmetic gets checked against a real ListObjectsV2 rather than a
// stubbed page: `seedBucket` writes `seed:<key>` as each body, so a key's size is
// 5 + key.length and the expected total is arithmetic the spec can state.
//
// Partial -> Continue is NOT covered here: it would need CHUNK_OBJECTS (50,000) seeded objects,
// and `seedBucket` batches in 20s precisely because a larger fan-out exhausts MiniStack's socket
// pool. `e2e/specs/web/bucket-size.spec.ts` covers it against the mock instead.
const KEYS = ['a.txt', 'docs/b.txt', 'docs/deep/c.txt'];
const EXPECTED_BYTES = KEYS.reduce((sum, key) => sum + 'seed:'.length + key.length, 0);

test.describe('Bucket size (extension mode, MiniStack backend)', () => {
    test.beforeEach(async ({ s3 }) => {
        await resetBucketWith(s3, KEYS);
    });

    test.afterEach(async ({ s3 }) => {
        await clearBucket(s3);
    });

    test('counts a bucket size against a real MiniStack listing', async ({ extensionPage }) => {
        const name = 'bucket-size-ministack';
        await openNewConnectionDialog(extensionPage);
        await fillConnectionForm(extensionPage, validMinistackValues({ name }));
        await clickSave(extensionPage);
        await expect(extensionPage.locator(rowByName(name))).toBeVisible();
        // The save-time exposure check raises a toast once its probe answers -- every MiniStack
        // bucket is anonymously readable -- and it can still be standing over the topbar when the
        // wrench click below lands, so clear it first rather than fight its exit animation.
        await dismissToasts(extensionPage);

        // The wrench navigates to /maintenance?connection=<id>, which selects the connection and
        // runs the upload check on its own -- the size card lists nothing until that check has run.
        await extensionPage.locator(sel.connectionRowMaintenance).first().click();
        await expect(extensionPage.locator(sel.maintenancePage)).toBeVisible();
        // Press Check now explicitly too, so the size card's bucket list does not depend on
        // timing the one-shot auto-check fires on arrival.
        await extensionPage.locator(sel.maintenanceCheck).click();

        // The detail panel shows one bucket at a time: pick ours rather than trusting the ranking.
        await extensionPage.locator(`${sel.maintenanceBucketRow}[data-bucket="${MINISTACK_DEFAULT_BUCKET}"]`).click();
        const row = extensionPage.locator(`${sel.maintenanceSizeRow}[data-bucket="${MINISTACK_DEFAULT_BUCKET}"]`);
        await expect(row).toBeVisible();
        await expect(row.locator(sel.maintenanceSizeAction)).toHaveText(/Measure/);

        await row.locator(sel.maintenanceSizeAction).click();
        // A count runs with no delimiter, so it sees folder-marker objects too -- exactly 3 keys
        // were seeded, and if the number comes out higher something else put an object there.
        await expect(row.locator(sel.maintenanceSizeObjects)).toHaveText('3 objects', { timeout: 15_000 });
        await expect.soft(row.locator(sel.maintenanceSizeBytes)).toHaveText(filesize(EXPECTED_BYTES));
        await expect.soft(row.locator(sel.maintenanceSizeBytes)).not.toContainText('counted so far');
        await expect.soft(row.locator(sel.maintenanceSizeAction)).toHaveText(/Re-measure/);
    });
});
