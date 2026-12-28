import { PutObjectCommand } from '@aws-sdk/client-s3';
import { test, expect, resetUserData } from '../fixtures/electron-app';
import { MINISTACK_DEFAULT_BUCKET } from '../fixtures/ministack';
import { rowByName, sel } from '../helpers/selectors';
import { createConnection } from '../helpers/connection-dialog';
import { openExplorerView } from '../helpers/explorer';
import { clearBucket, getMinistackS3 } from '../helpers/s3';
import { provisionMinistack } from '../helpers/ministack-provision';
import { expectSandboxed, frameReach, makePdf, openPdfFrame } from '../helpers/pdf';

/**
 * A PDF in the desktop app opens in the same sandboxed viewer as on web and in the extension.
 * Framed from file:// the viewer page never started: its origin is opaque, and Chromium
 * refuses an opaque origin every file:// script and stylesheet. The main process serves it from
 * `sv-viewer://pdf` instead (viewer-protocol.ts), with the page's own CSP rather than the
 * renderer's, which would refuse its blob: modules. Only a real Electron shows either.
 */

const TEXT = 'Hello from a desktop PDF';
const s3 = getMinistackS3();

test.beforeAll(async () => {
    resetUserData();
    await provisionMinistack();
    await clearBucket(s3);
    await s3.send(new PutObjectCommand({
        Bucket: MINISTACK_DEFAULT_BUCKET, Key: 'report.pdf', Body: makePdf(TEXT), ContentType: 'application/pdf',
    }));
});

test.afterAll(async () => {
    await clearBucket(s3);
    resetUserData();
});

test('a PDF from a device connection renders in the sandboxed viewer, with no reach into the app', async ({ appPage }) => {
    const name = 'desktop pdf';
    await createConnection(appPage, { name });
    await appPage.locator(`${rowByName(name)} ${sel.connectionRowOpen}`).click();
    await openExplorerView(appPage);

    const frame = await openPdfFrame(appPage, 'report.pdf');
    await expect(frame.locator('.textLayer')).toContainText(TEXT, { timeout: 20_000 });
    await expect.soft(frame.locator('#pageCount')).toHaveText('/ 1');
    // pdf.js parses on a worker of its own. The frame cannot start a module worker from a blob:
    // URL, so viewer.js starts a classic one that imports the module. Left to start its own,
    // pdf.js falls back to a "fake worker" on the frame's thread, which still renders, so only
    // this tells them apart: the fake one loads the worker module here, which sets `pdfjsWorker`.
    expect.soft(await frame.evaluate(() => typeof (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker),
        'pdf.js runs on the frame\'s thread').toBe('undefined');

    // Nor the renderer's files, nor the scheme's other paths.
    const fetches = { file: 'file:///', scheme: 'sv-viewer://pdf/index.html' };
    expectSandboxed(await frameReach(frame, fetches), fetches);
    // The preload bridge is the main frame's alone.
    expect.soft(await frame.evaluate(() => typeof (window as unknown as { electronAPI?: unknown }).electronAPI))
        .toBe('undefined');
});
