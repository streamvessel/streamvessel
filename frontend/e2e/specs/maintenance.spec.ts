import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, expect } from '../fixtures/extension';
import { abortAllUnfinishedUploads, clearBucket, listKeys } from '../helpers/s3';
import { MINISTACK_DEFAULT_BUCKET } from '../fixtures/ministack';
import { sel } from '../helpers/selectors';
import { MULTIPART_THRESHOLD_BYTES, PART_CONCURRENCY, planParts } from '../../src/app/sv/storage-manager/service/multipart-plan';

const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 3600 * 1000).toISOString();
const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3600 * 1000).toISOString();
const bucketOf = (url: string) => new URL(url).pathname.replace(/^\/|\/$/g, '');

type StubUpload = { key: string; id: string; initiated: string };

const uploadsXml = (uploads: StubUpload[]) => `<?xml version="1.0" encoding="UTF-8"?>
<ListMultipartUploadsResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
  <Bucket>${MINISTACK_DEFAULT_BUCKET}</Bucket><IsTruncated>false</IsTruncated>
  ${uploads.map(u => `<Upload><Key>${u.key}</Key><UploadId>${u.id}</UploadId><Initiated>${u.initiated}</Initiated><StorageClass>STANDARD</StorageClass></Upload>`).join('')}
</ListMultipartUploadsResult>`;

const listPartsXml = `<?xml version="1.0" encoding="UTF-8"?>
<ListPartsResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><IsTruncated>false</IsTruncated>
<Part><PartNumber>1</PartNumber><Size>1048576</Size><LastModified>2026-09-01T00:00:00.000Z</LastModified><ETag>"e"</ETag></Part>
</ListPartsResult>`;

// The first test below stubs ListMultipartUploads, ListParts and the abort DELETE with
// page.route, so it does not depend on MiniStack supporting them. The second test drives a real
// multipart upload through MiniStack end to end: "Uploading now" depends on the connection's own
// ListMultipartUploads call finding the upload this tab just started, so that part cannot be faked
// without losing the thing under test.
test.describe('Maintenance: unfinished uploads on a connection this device holds', () => {
    test.beforeEach(async ({ s3 }) => {
        await clearBucket(s3);
    });

    // The second test leaves a real multipart upload running on MiniStack until it completes;
    // this is the backstop for whatever a failed assertion, or a page.close() that outran the
    // upload, leaves behind. clearBucket alone cannot see an open multipart upload.
    test.afterEach(async ({ s3 }) => {
        await abortAllUnfinishedUploads(s3);
        await clearBucket(s3);
    });

    test('lists unfinished uploads, flags the stale one, measures it, and aborts it', async ({ extensionPage, extensionId, openSeeded }) => {
        await openSeeded();

        let remaining: StubUpload[] = [
            { key: 'orphans/measured.bin', id: 'u-measured', initiated: daysAgo(12) },
            { key: 'orphans/bare.bin', id: 'u-bare', initiated: hoursAgo(1) },
        ];
        const aborted: string[] = [];

        // ListMultipartUploads (?uploads). The seeded connection has no bucketPath, so
        // getBuckets() lists every bucket ListBuckets returns -- both the default and the
        // second e2e bucket -- and the page checks each one. Only the default bucket's path
        // carries the stubbed uploads; the other reads as empty regardless of what a real
        // MiniStack would say about a bucket that was never seeded.
        await extensionPage.route(url => url.searchParams.has('uploads'), route => {
            // The SDK's path-style, bucket-level path carries a trailing slash (`/<bucket>/`),
            // so the comparison strips it; matching on `/<bucket>` alone never fires.
            const isDefaultBucket = bucketOf(route.request().url()) === MINISTACK_DEFAULT_BUCKET;
            return route.fulfill({
                status: 200, contentType: 'application/xml',
                body: uploadsXml(isDefaultBucket ? remaining : []),
            });
        });

        // ListParts (GET) and AbortMultipartUpload (DELETE) both carry ?uploadId=. Excluding
        // partNumber keeps this from ever matching an UploadPart PUT.
        await extensionPage.route(
            url => url.searchParams.has('uploadId') && !url.searchParams.has('partNumber'),
            route => {
                const id = new URL(route.request().url()).searchParams.get('uploadId')!;
                if (route.request().method() === 'DELETE') {
                    aborted.push(id);
                    remaining = remaining.filter(u => u.id !== id);
                    return route.fulfill({ status: 204, body: '' });
                }
                return route.fulfill({ status: 200, contentType: 'application/xml', body: listPartsXml });
            },
        );

        await extensionPage.goto(`chrome-extension://${extensionId}/index.html#/s3-connections`);
        await extensionPage.locator(sel.connectionRowMaintenance).first().click();
        await expect(extensionPage.locator(sel.maintenancePage)).toBeVisible();
        // The detail panel lists one bucket's uploads; the stale one puts this bucket first anyway.
        await extensionPage.locator(`${sel.maintenanceBucketRow}[data-bucket="${MINISTACK_DEFAULT_BUCKET}"]`).click();
        await expect(extensionPage.locator(sel.unfinishedUploadRow)).toHaveCount(2);
        await expect.soft(extensionPage.locator(sel.maintenanceTileStale)).toHaveText('1');
        await expect.soft(extensionPage.locator(sel.unfinishedAbortStale)).toBeEnabled();

        const measuredRow = extensionPage.locator(sel.unfinishedUploadRow, { has: extensionPage.getByText('orphans/measured.bin') });
        await measuredRow.locator(sel.unfinishedMeasure).click();
        await expect(measuredRow).toContainText('1.05 MB');

        // PrimeNG's checkbox lays its transparent native input over the box, so the click lands
        // on the input.
        await measuredRow.locator('.p-checkbox-input').click();
        await expect(measuredRow.locator('input[type="checkbox"]')).toBeChecked();
        await extensionPage.locator(sel.unfinishedAbortSelected).click();
        await expect(extensionPage.locator(sel.confirmDialog)).toContainText('orphans/measured.bin');
        await extensionPage.locator(sel.confirmDialogAccept).click();

        await expect(extensionPage.locator(sel.unfinishedUploadRow)).toHaveCount(1);
        expect(aborted).toEqual(['u-measured']);
    });

    test('an upload this tab is running shows as uploading now and cannot be selected', async ({ extensionPage, extensionId, openSeeded, s3 }) => {
        test.setTimeout(150_000);
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-maint-'));
        const file = path.join(dir, 'live.bin');
        // One byte over the threshold: two parts, the second a single byte, so only the 32 MiB
        // first part weighs on Playwright's channel (below).
        const size = MULTIPART_THRESHOLD_BYTES + 1;
        fs.writeFileSync(file, Buffer.alloc(size));

        // Hold every UploadPart PUT open once CreateMultipartUpload has answered, so the upload
        // is registered and stays registered while the page is inspected.
        let release: () => void = () => undefined;
        const gate = new Promise<void>(resolve => release = resolve);
        let held = 0;
        await extensionPage.route(/[?&]partNumber=\d+&uploadId=/, async route => {
            if (route.request().method() === 'PUT') {
                held++;
                await gate;
            }
            await route.continue().catch(() => undefined);
        });

        try {
            await openSeeded();
            await extensionPage.locator(sel.explorerUploadButton).click();
            await expect(extensionPage.locator(sel.fileUploadInput)).toBeAttached();
            await extensionPage.locator(sel.fileUploadInput).setInputFiles(file);
            await expect(extensionPage.locator(sel.uploadProgressClose)).toHaveText(/Stop uploading/);
            // With routes installed (the fixture's and this one) Playwright intercepts every
            // request and carries its whole body over its channel to the browser. A click sent
            // before every part has reached this gate hangs behind them at "performing click action".
            await expect.poll(() => held, { timeout: 30_000 })
                .toBe(Math.min(planParts(size).count, PART_CONCURRENCY));

            // Hash navigation keeps the app, and its pipeline, alive.
            await extensionPage.goto(`chrome-extension://${extensionId}/index.html#/s3-connections`);
            // The panel follows, over the row's buttons in this small window: move it up by its title.
            const title = (await extensionPage.locator('.sv-progress-dialog .p-dialog-title').boundingBox())!;
            await extensionPage.mouse.move(title.x + 20, title.y + title.height / 2);
            await extensionPage.mouse.down();
            await extensionPage.mouse.move(title.x + 20, 40, { steps: 5 });
            await extensionPage.mouse.up();
            await extensionPage.locator(sel.connectionRowMaintenance).first().click();
            await extensionPage.locator(`${sel.maintenanceBucketRow}[data-bucket="${MINISTACK_DEFAULT_BUCKET}"]`).click();
            const live = extensionPage.locator(sel.unfinishedUploadRow, { has: extensionPage.getByText('live.bin') });
            await expect(live).toContainText('Uploading now');
            await expect(live.locator('input[type="checkbox"]')).toBeDisabled();
            await expect(extensionPage.locator(sel.unfinishedAbortStale)).toBeDisabled();

            // Let the held PUTs -- and the CompleteMultipartUpload behind them -- finish while
            // the page, and this test, are still alive. Returning first would let the fixture's
            // page.close() race the unstalled upload and leave it open on MiniStack, invisible
            // to clearBucket. Mirrors upload-multipart.spec.ts's own wait for the same reason.
            release();
            await expect.poll(() => listKeys(s3), { timeout: 90_000 }).toContain('live.bin');
        } finally {
            release();
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});
