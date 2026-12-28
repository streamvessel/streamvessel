import { PutObjectCommand } from '@aws-sdk/client-s3';
import type { Frame } from '@playwright/test';
import { test, expect } from '../fixtures/extension';
import { MINISTACK_DEFAULT_BUCKET } from '../fixtures/ministack';
import { clearBucket } from '../helpers/s3';
import { expectSandboxed, frameReach } from '../helpers/pdf';
import { closeViewer, makeDocx, makeWorkbook, openOfficeFrame } from '../helpers/office';

/** Only a real extension shows the parsers ship in the build and the manifest's sandbox lets them start. */

const TEXT = 'Hello from a Word document in the extension';

async function expectContained(frame: Frame): Promise<void> {
    const fetches = { network: 'https://outside.example/' };
    expectSandboxed(await frameReach(frame, fetches), fetches);
    // A sandbox page is given no extension APIs.
    expect.soft(await frame.evaluate(() => typeof (globalThis as { chrome?: { storage?: unknown } }).chrome?.storage))
        .toBe('undefined');
}

test('a Word document and a workbook from a device connection render in the sandboxed viewer',
    async ({ s3, extensionPage, openSeededExplorerView }) => {
        await clearBucket(s3);
        await s3.send(new PutObjectCommand({
            Bucket: MINISTACK_DEFAULT_BUCKET, Key: 'report.docx', Body: await makeDocx(TEXT, 'https://outside.example/'),
        }));
        await s3.send(new PutObjectCommand({
            Bucket: MINISTACK_DEFAULT_BUCKET, Key: 'budget.xls',
            Body: makeWorkbook({ Budget: [['Item', 'Cost'], ['Rent', 1200]] }, 'biff8'),
        }));
        await openSeededExplorerView();

        const word = await openOfficeFrame(extensionPage, 'report.docx');
        await expect(word.locator('section.docx')).toContainText(TEXT, { timeout: 20_000 });
        await expectContained(word);
        await closeViewer(extensionPage);

        // Excel 97 needs SheetJS's code pages, a script of their own in the extension.
        const workbook = await openOfficeFrame(extensionPage, 'budget.xls');
        await expect(workbook.locator('#sheet table')).toContainText('Rent', { timeout: 20_000 });
        await expectContained(workbook);
    });
