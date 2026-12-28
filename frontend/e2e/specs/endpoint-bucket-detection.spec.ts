import { test, expect } from '../fixtures/extension';
import { sel } from '../helpers/selectors';
import {
    ensureAdvancedExpanded,
    fillConnectionForm,
    openNewConnectionDialog,
} from '../helpers/connection-dialog';
import { startBucketVhostStub, type BucketVhostStub } from '../helpers/bucket-vhost-stub';

/** Host the DNS map points at the stub. Any *.digitaloceanspaces.com resolves there. */
const BUCKET_VHOST_HOST = 'mybucket.nyc3.digitaloceanspaces.com';

/**
 * A virtual-hosted bucket URL — the shape users copy out of the DO Spaces console.
 * http, not https: the stub serves plaintext, and the detector preserves the typed scheme.
 */
const BUCKET_VHOST_ENDPOINT = `http://${BUCKET_VHOST_HOST}`;

/** What the split should produce: the same URL with the bucket label removed. */
const DO_SERVICE_ENDPOINT = 'http://nyc3.digitaloceanspaces.com';

/** The bucket baked into BUCKET_VHOST_ENDPOINT. */
const BUCKET_VHOST_BUCKET = 'mybucket';

const BUCKET_VHOST_ACCESS_KEY = 'AKIATESTKEYDOEXAMPLE';
const BUCKET_VHOST_SECRET_KEY = 'secret/key+doexample';

/**
 * Endpoint-with-bucket detection.
 *
 * Runs in its own project so `*.digitaloceanspaces.com` can be DNS-mapped onto a local stub
 * that behaves like a real bucket virtual-host: 200 + `x-amz-bucket-region` + a body the SDK
 * parses as an empty bucket list. See helpers/bucket-vhost-stub.ts for why MiniStack can't
 * serve this case.
 *
 * The banner half of this feature shipped as dead code once (the SDK never populates
 * `$metadata.httpHeaders`, so the header signal was always absent) and every unit test still
 * passed. These specs exist so that can't recur silently.
 *
 * Confirmed to have teeth: restoring the original `$metadata.httpHeaders` read fails the
 * post-Test banner test below. The inline hint reads the endpoint string alone, so its tests
 * are unit specs (s3-local-connection.component.spec.ts).
 */

const DO_FORM = {
    name: 'e2e do vhost',
    accessKey: BUCKET_VHOST_ACCESS_KEY,
    secretKey: BUCKET_VHOST_SECRET_KEY,
};

let stub: BucketVhostStub;

test.beforeAll(async () => {
    stub = await startBucketVhostStub();
});

test.afterAll(async () => {
    await stub?.close();
});

test.describe('endpoint-bucket detection — post-Test banner', () => {
    /**
     * The regression guard that matters. The inline hint is dismissed first, so the ONLY thing
     * that can surface the fix is the Test response itself — without that, layer 1 renders a
     * similar affordance and this would pass even with the banner completely broken.
     */
    test('surfaces the fix when the test succeeds but lists no buckets, and applying it splits the endpoint', async ({ extensionPage: page }) => {
        const before = stub.requests.length;

        await openNewConnectionDialog(page, 'do_spaces');
        await fillConnectionForm(page, { ...DO_FORM, endpoint: BUCKET_VHOST_ENDPOINT });

        await page.locator(sel.endpointBucketHintDismiss).click();
        await expect(page.locator(sel.endpointBucketHint)).toBeHidden();

        await page.locator(sel.testButton).click();

        // The test SUCCEEDS — this is the silent dead end, not an error state.
        await expect(page.locator(sel.testPositiveIcon)).toBeVisible({ timeout: 15_000 });
        await expect(page.locator(sel.testNegativeIcon)).toBeHidden();
        // ...and lists nothing, because ListBuckets against a bucket vhost returns no buckets.
        await expect(page.locator(`${sel.bucketList} tbody tr`)).toHaveCount(0);

        // The banner explains why.
        const banner = page.locator(sel.bucketScopeMismatchBanner);
        await expect(banner).toBeVisible();
        await expect(banner).toContainText(BUCKET_VHOST_BUCKET);

        // Prove the SDK actually reached the stub at the bucket vhost, i.e. the detection came
        // from a real response rather than the endpoint string alone.
        const seen = stub.requests.slice(before);
        expect(seen.length).toBeGreaterThan(0);
        expect(seen.some(r => r.host === BUCKET_VHOST_HOST)).toBe(true);

        // The banner is still up, so applying its fix costs nothing extra here.
        await page.locator(sel.bucketScopeMismatchFix).click();
        await expect.soft(page.locator(sel.serviceEndpointInput)).toHaveValue(DO_SERVICE_ENDPOINT);
        await ensureAdvancedExpanded(page);
        await expect.soft(page.locator(sel.bucketPathInput)).toHaveValue(BUCKET_VHOST_BUCKET);
    });

});
