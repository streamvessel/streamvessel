import { PutObjectCommand } from '@aws-sdk/client-s3';
import type { Frame } from '@playwright/test';
import { test, expect } from '../fixtures/extension';
import { MINISTACK_DEFAULT_BUCKET } from '../fixtures/ministack';
import { clearBucket } from '../helpers/s3';
import { openExplorerView } from '../helpers/explorer';
import { setExtensionStorage } from '../helpers/extension-storage';
import {
    expectSandboxed, frameReach, makePdf, openPdfFrame, PRESIGN_ROUTE, routePresignedPdfs,
} from '../helpers/pdf';

/**
 * A PDF opens in the same sandboxed viewer in the extension as on web, for both kinds of
 * connection. Before, a device PDF went to `window.open(blobUrl)` (an about:blank tab, or
 * nothing when the popup was blocked) and an account PDF framed a pdf.js the extension build did
 * not copy. What only a real extension shows: the viewer's assets are in the build, the manifest
 * declares the page a sandbox page with a policy that lets pdf.js start, and the frame stays an
 * opaque origin with no extension APIs.
 */

const TEXT = 'Hello from a PDF in the extension';
const BUCKET = 'https://pdf-bucket.example';
const FETCHES = { network: `${BUCKET}/` };

/** Once the PDF has rendered: the frame reaches nothing of the extension. */
async function expectContained(frame: Frame): Promise<void> {
    await expect.soft(frame.locator('#pageCount')).toHaveText('/ 1');
    expectSandboxed(await frameReach(frame, FETCHES), FETCHES);
    // A sandbox page is given no extension APIs; this one never asks for any.
    expect.soft(await frame.evaluate(() => typeof (globalThis as { chrome?: { storage?: unknown } }).chrome?.storage))
        .toBe('undefined');
}

test.describe('PDF viewer (extension mode)', () => {
    // The context is the worker's: a route left behind would answer the next spec's requests.
    test.afterEach(async ({ context }) => {
        await context.unroute(PRESIGN_ROUTE);
        await context.unroute(`${BUCKET}/**`);
    });

    test('a PDF from a device connection renders in the sandboxed viewer', async ({ s3, extensionPage, openSeededExplorerView }) => {
        await clearBucket(s3);
        await s3.send(new PutObjectCommand({
            Bucket: MINISTACK_DEFAULT_BUCKET, Key: 'report.pdf', Body: makePdf(TEXT), ContentType: 'application/pdf',
        }));
        await openSeededExplorerView();

        const frame = await openPdfFrame(extensionPage, 'report.pdf');
        await expect(frame.locator('.textLayer')).toContainText(TEXT, { timeout: 20_000 });
        await expectContained(frame);
    });

    test('a PDF from an account connection renders in the sandboxed viewer', async ({ context, extensionPage, extensionId, mockBackend }) => {
        const pdf = makePdf(TEXT);
        const connectionId = mockBackend.seedConnection({
            connectionId: 'acc-pdf',
            connectionName: 'Account PDFs',
            serviceEndpoint: 'https://s3.eu-west-1.amazonaws.com',
            accessKey: 'AKIAEXAMPLE',
            type: 'cloud',
        }).connectionId!;
        mockBackend.setBuckets(connectionId, ['account-bucket']);
        mockBackend.seedListing(connectionId, 'account-bucket', '', [
            { bucket: 'account-bucket', key: 'report.pdf', size: pdf.length, lastModified: '2026-01-01T00:00:00Z' },
        ]);
        await routePresignedPdfs(context, BUCKET, { 'report.pdf': pdf });
        // Signed in, as the email flow leaves it (backend-connections.spec.ts walks that flow).
        await setExtensionStorage(context, {
            'auth.clientToken': {
                token: 'mock-client-token',
                expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
                email: 'user@example.com',
            },
        });
        // A hash change keeps the document, which read the token at boot: reload it.
        await extensionPage.goto(`chrome-extension://${extensionId}/index.html#/s3-explorer?open=${connectionId}`);
        await extensionPage.reload();
        await openExplorerView(extensionPage);

        const frame = await openPdfFrame(extensionPage, 'report.pdf');
        await expect(frame.locator('.textLayer')).toContainText(TEXT, { timeout: 20_000 });
        await expectContained(frame);
    });
});
