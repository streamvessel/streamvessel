import { PutObjectCommand } from '@aws-sdk/client-s3';
import { test, expect, resetUserData } from '../fixtures/electron-app';
import { MINISTACK_DEFAULT_BUCKET } from '../fixtures/ministack';
import { rowByName, sel } from '../helpers/selectors';
import { createConnection } from '../helpers/connection-dialog';
import { openExplorerView } from '../helpers/explorer';
import { clearBucket, getMinistackS3 } from '../helpers/s3';
import { provisionMinistack } from '../helpers/ministack-provision';
import { expectSandboxed, frameReach } from '../helpers/pdf';
import { closeViewer, makeDocx, makeWorkbook, openOfficeFrame } from '../helpers/office';

/** The desktop app serves the Office page from `sv-viewer://pdf` (viewer-protocol.ts). */

const TEXT = 'Hello from a desktop Word document';
const s3 = getMinistackS3();

test.beforeAll(async () => {
    resetUserData();
    await provisionMinistack();
    await clearBucket(s3);
    await s3.send(new PutObjectCommand({
        Bucket: MINISTACK_DEFAULT_BUCKET, Key: 'report.docx', Body: await makeDocx(TEXT, 'https://outside.example/'),
    }));
    await s3.send(new PutObjectCommand({
        Bucket: MINISTACK_DEFAULT_BUCKET, Key: 'budget.xlsx', Body: makeWorkbook({ Budget: [['Item', 'Cost'], ['Rent', 1200]] }),
    }));
});

test.afterAll(async () => {
    await clearBucket(s3);
    resetUserData();
});

test('a Word document and a workbook from a device connection render in the sandboxed viewer', async ({ appPage }) => {
    const name = 'desktop office';
    await createConnection(appPage, { name });
    await appPage.locator(`${rowByName(name)} ${sel.connectionRowOpen}`).click();
    await openExplorerView(appPage);

    const fetches = { file: 'file:///', scheme: 'sv-viewer://pdf/index.html' };
    const word = await openOfficeFrame(appPage, 'report.docx');
    await expect(word.locator('section.docx')).toContainText(TEXT, { timeout: 20_000 });
    expectSandboxed(await frameReach(word, fetches), fetches);
    expect.soft(await word.evaluate(() => typeof (window as unknown as { electronAPI?: unknown }).electronAPI))
        .toBe('undefined');
    await closeViewer(appPage);

    const workbook = await openOfficeFrame(appPage, 'budget.xlsx');
    await expect(workbook.locator('#sheet table')).toContainText('Rent', { timeout: 20_000 });
    expectSandboxed(await frameReach(workbook, fetches), fetches);
});
