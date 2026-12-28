import { type Page } from '@playwright/test';
import { test, expect } from '../fixtures/extension';
import { sel, rowByName } from '../helpers/selectors';
import {
    clickSave,
    fillBucketPath,
    fillConnectionForm,
    openNewConnectionDialog,
    validMinistackValues,
} from '../helpers/connection-dialog';
import { clearBucket, seedBucket } from '../helpers/s3';
import { MINISTACK_DEFAULT_BUCKET } from '../fixtures/ministack';
import { MINISTACK_PORT } from '../env';

/**
 * MiniStack cannot make a bucket `private` -- nothing in its compose file or its seed script
 * enforces a bucket policy, and LocalStack-family emulators don't enforce request signing, so an
 * unsigned request answers exactly as a signed one would regardless of policy. So the two probe
 * requests are fulfilled here with page.route (design doc "End to end, extension (MiniStack)"),
 * the same mechanism upload-cancel-confirm.spec.ts already uses to stall a MiniStack PUT.
 *
 * Both the probes and the SDK's own authenticated key-selection listing (ListObjectsV2,
 * MaxKeys: 10) share this MiniStack host and the same list-type=2 query parameter, so they
 * can't be told apart by URL shape alone: the listing probe is matched on max-keys=1 (the
 * key-selection listing always asks for 10) and the object probe on its Range: bytes=0-0
 * header. Everything else -- the key-selection listing among it -- falls through to the real
 * MiniStack via route.fallback().
 */
async function stubProbes(
    page: Page, opts: { listingStatus: number; objectStatus: number },
): Promise<{ listingCalls: string[]; objectCalls: string[] }> {
    const listingCalls: string[] = [];
    const objectCalls: string[] = [];
    await page.route(new RegExp(`:${MINISTACK_PORT}/`), async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.searchParams.get('max-keys') === '1') {
            listingCalls.push(url.pathname);
            await route.fulfill({
                status: opts.listingStatus,
                contentType: 'application/xml',
                body: opts.listingStatus === 200
                    ? '<?xml version="1.0" encoding="UTF-8"?><ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"></ListBucketResult>'
                    : '<?xml version="1.0" encoding="UTF-8"?><Error><Code>AccessDenied</Code></Error>',
            });
            return;
        }
        if (request.headers()['range'] === 'bytes=0-0') {
            objectCalls.push(url.pathname);
            await route.fulfill({
                status: opts.objectStatus,
                contentType: 'application/xml',
                body: '<?xml version="1.0" encoding="UTF-8"?><Error><Code>AccessDenied</Code></Error>',
            });
            return;
        }
        await route.fallback();
    });
    return { listingCalls, objectCalls };
}

test.describe('Bucket exposure chip (extension mode, MiniStack backend)', () => {
    test.beforeEach(async ({ s3 }) => {
        await clearBucket(s3);
        // The objects reading is only probed once the authenticated key-selection listing
        // finds a real key (design doc §4) -- an empty bucket never sends the second probe.
        await seedBucket(s3, ['exposure-probe-target.txt']);
    });

    test.afterEach(async ({ s3 }) => {
        await clearBucket(s3);
    });

    test('a bucket a stranger can list gets the exposure chip, with its tooltip', async ({ extensionPage }) => {
        const { objectCalls } = await stubProbes(extensionPage, { listingStatus: 200, objectStatus: 403 });

        const name = 'exposure-public';
        await openNewConnectionDialog(extensionPage);
        await fillConnectionForm(extensionPage, validMinistackValues({ name }));
        // Scoped to the one bucket this run seeded, so exactly one bucket is checked and the
        // tooltip's denominator is predictable -- see the task brief's decision 2: an
        // unaddressable IP host with virtual-host addressing is refused by design, so the
        // connection stays path-style (validMinistackValues' default).
        await fillBucketPath(extensionPage, MINISTACK_DEFAULT_BUCKET);
        await clickSave(extensionPage);

        const row = extensionPage.locator(rowByName(name));
        await expect(row).toBeVisible();

        // Confirms the save-time check actually ran end to end, not merely that no chip
        // appeared yet.
        await expect.poll(() => objectCalls.length, { timeout: 15_000 }).toBeGreaterThan(0);

        const badge = row.locator(sel.connectionRowExposureBadge);
        await expect(badge).toBeVisible();
        await expect(badge).toHaveText('1');
        await expect(badge).toHaveAttribute('aria-label', '1 of 1 buckets can be read by anyone');
    });

    test('a bucket that refuses both probes gets no chip', async ({ extensionPage }) => {
        const { objectCalls } = await stubProbes(extensionPage, { listingStatus: 403, objectStatus: 403 });

        const name = 'exposure-private';
        await openNewConnectionDialog(extensionPage);
        await fillConnectionForm(extensionPage, validMinistackValues({ name }));
        await fillBucketPath(extensionPage, MINISTACK_DEFAULT_BUCKET);
        await clickSave(extensionPage);

        const row = extensionPage.locator(rowByName(name));
        await expect(row).toBeVisible();
        await expect.poll(() => objectCalls.length, { timeout: 15_000 }).toBeGreaterThan(0);

        await expect(row.locator(sel.connectionRowExposureBadge)).toHaveCount(0);
    });
});
