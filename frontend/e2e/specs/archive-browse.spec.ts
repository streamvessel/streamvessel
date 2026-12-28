import { HeadObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { gzipSync } from 'node:zlib';
import { test, expect } from '../fixtures/extension';
import { clearBucket, listKeys } from '../helpers/s3';
import { sel } from '../helpers/selectors';
import { MINISTACK_DEFAULT_BUCKET } from '../fixtures/ministack';
import { makeZip } from '../helpers/zip';

/**
 * A zip opens as a folder in the two-pane view, read with ranged GETs against MiniStack —
 * the extension's SDK path. The unit specs cover the format and the web path's Range header;
 * this is what proves a real S3 answers the suffix read the listing starts with.
 */
test.describe('Browsing a zip as a folder (extension mode, MiniStack backend)', () => {
    test.beforeEach(async ({ s3 }) => {
        await clearBucket(s3);
        await s3.send(new PutObjectCommand({
            Bucket: MINISTACK_DEFAULT_BUCKET,
            Key: 'bundle.zip',
            Body: makeZip([
                { name: 'docs/readme.txt', content: 'hello from inside the zip '.repeat(40), deflate: true },
                { name: 'top.txt', content: 'top level' },
            ]),
        }));
    });

    test('opens the archive, walks into a folder and reads an entry', async ({ extensionPage, openSeededExplorerView, s3 }) => {
        await openSeededExplorerView();
        // Outside the archive the toolbar offers Upload and Delete: what their absence below is
        // measured against.
        await expect(extensionPage.locator(sel.feActionUpload)).toBeVisible();
        await expect(extensionPage.locator(sel.feActionDelete)).toBeVisible();

        await extensionPage.locator(sel.feRow('bundle.zip')).dblclick();
        await expect(extensionPage.locator(sel.feRow('docs'))).toBeVisible();
        await expect.soft(extensionPage.locator(sel.feRow('top.txt'))).toBeVisible();
        await expect.soft(extensionPage.locator(sel.feBreadcrumb)).toContainText('bundle.zip');
        await expect.soft(extensionPage.locator(sel.feBreadcrumb)).not.toContainText('bundle.zip!');
        await expect.soft(extensionPage.getByTestId('file-list-parent'), 'the way back out').toBeVisible();
        // Read-only because of where it is: said on the archive's segment, with the write
        // controls left out rather than greyed. Upload's absence is checked after the listing
        // landed, so it cannot pass merely because the toolbar has not drawn yet.
        await expect.soft(extensionPage.locator('[data-testid^="breadcrumb-archive-readonly-"]')).toBeVisible();
        await expect.soft(extensionPage.locator('[data-testid^="breadcrumb-archive-readonly-"]')).toHaveText('Read-only');
        await expect.soft(extensionPage.locator(sel.feActionUpload)).toHaveCount(0);
        await extensionPage.locator(sel.feRow('top.txt')).click();
        await expect.soft(extensionPage.locator(sel.feActionDelete)).toHaveCount(0);

        await extensionPage.locator(sel.feRow('docs')).dblclick();
        await extensionPage.locator(sel.feRow('readme.txt')).dblclick();
        await expect(extensionPage.locator('.monaco-editor').first()).toContainText('hello from inside the zip',
            { timeout: 20_000 });
        await expect.soft(extensionPage.getByTestId('viewer-path')).toHaveText('bundle.zip › docs/readme.txt');
        await expect.soft(extensionPage.getByTestId('viewer-path')).not.toContainText('!/');

        // Browsing is read-only: nothing was written next to the archive.
        expect(await listKeys(s3)).toEqual(['bundle.zip']);
    });

    // The SDK's fetch decodes like any other (e2e/specs/web/content-encoding.spec.ts), so the
    // archive arrives already decompressed and must open all the same.
    test('shows a .gz stored with Content-Encoding: gzip decompressed', async ({ extensionPage, openSeededExplorerView, s3 }) => {
        const text = 'line of an encoded log\n'.repeat(300);
        await s3.send(new PutObjectCommand({
            Bucket: MINISTACK_DEFAULT_BUCKET,
            Key: 'encoded.log.gz',
            Body: gzipSync(Buffer.from(text)),
            ContentEncoding: 'gzip',
        }));
        // Without this the spec would pass against an emulator that silently drops the header.
        const stored = await s3.send(new HeadObjectCommand({ Bucket: MINISTACK_DEFAULT_BUCKET, Key: 'encoded.log.gz' }));
        expect(stored.ContentEncoding).toBe('gzip');

        await openSeededExplorerView();
        // One file inside, so it opens as that file rather than as a folder of one.
        await extensionPage.locator(sel.feRow('encoded.log.gz')).dblclick();
        await expect(extensionPage.locator('.monaco-editor').first()).toContainText('line of an encoded log',
            { timeout: 20_000 });
    });
});
