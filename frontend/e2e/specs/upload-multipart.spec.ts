import { test, expect } from '../fixtures/extension';
import { clearBucket, listKeys } from '../helpers/s3';
import { sel } from '../helpers/selectors';
import { expectAssembled, writeMarkedFile, type MarkedFile } from '../helpers/multipart-file';

// Above the threshold an upload to a device connection is written in parts by the SDK's own
// multipart commands (see writeThroughSdk). Unit specs drive that path against a fake client;
// this is the only place the real client, the real signing and a real S3 assemble the parts.
// lib-storage's Upload passed every unit test and corrupted exactly this transfer.
test.describe('multipart upload to a device connection', () => {
    let marked: MarkedFile | undefined;

    test.beforeAll(() => {
        marked = writeMarkedFile('sv-multipart-');
    });

    test.beforeEach(async ({ s3 }) => {
        await clearBucket(s3);
    });

    test.afterAll(() => marked?.remove());

    test('assembles a 40 MiB file from its parts', async ({ extensionPage, openSeeded, s3 }) => {
        test.setTimeout(120_000);
        await openSeeded();

        await extensionPage.locator(sel.explorerUploadButton).click();
        await extensionPage.locator(sel.fileUploadInput).setInputFiles(marked!.file);

        await expect.poll(() => listKeys(s3), { timeout: 90_000 }).toEqual(['big.bin']);
        await expectAssembled(s3, 'big.bin');
        await expect(extensionPage.locator(sel.uploadProgressClose)).toHaveText(/Close/);
    });
});
