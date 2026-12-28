import type { Page, Request } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, expect, resetUserData } from '../fixtures/electron-app';
import { MINISTACK_DEFAULT_BUCKET, MINISTACK_ENDPOINT, MINISTACK_ROLE_ARN } from '../fixtures/ministack';
import { MINISTACK_PORT } from '../env';
import { sel, rowByName } from '../helpers/selectors';
import {
    clickSave,
    clickTestConnection,
    createConnection,
    fillConnectionForm,
    openNewConnectionDialog,
    validMinistackValues,
} from '../helpers/connection-dialog';
import { openExplorerView, openFileRowKebab, openFolderNodeKebab, sendHeldDelete } from '../helpers/explorer';
import { pickFiles } from '../helpers/upload';
import { dismissToasts } from '../helpers/toast';
import {
    abortAllUnfinishedUploads, clearBucket, getMinistackS3, getObjectBody, listKeys, seedBucket,
} from '../helpers/s3';
import { provisionMinistack } from '../helpers/ministack-provision';
import { expectAssembled, writeMarkedFile, type MarkedFile } from '../helpers/multipart-file';

/**
 * S3 in the desktop app, against the same MiniStack the extension suite uses.
 *
 * The desktop renderer runs the extension's data path -- direct AWS SDK calls from the page,
 * S3LocalService behind DynamicS3Service -- but from a file:// page in Electron rather than a
 * chrome-extension:// page with host permissions. electron-webdav.spec.ts proves against a
 * server that counts what it receives that such a page sends no preflight and reads every
 * header; this is the S3 half: Test, list, both upload paths, download, copy and delete,
 * assume-role, and the headers the renderer sends.
 *
 * Each test names its own connection: they share one store, emptied only around the file.
 */

// The two AWS hosts go to MiniStack for the assume-role test, as in the extension's
// chromium-extension-aws-rewrite project. The other tests use a 127.0.0.1 endpoint.
test.use({
    hostResolverRules: [
        `MAP s3.amazonaws.com 127.0.0.1:${MINISTACK_PORT}`,
        `MAP sts.amazonaws.com 127.0.0.1:${MINISTACK_PORT}`,
    ],
});

// The two-pane view's Upload sits inside its own action group.
const FE_UPLOAD_TRIGGER = `${sel.feActionUpload} ${sel.explorerUploadButton}`;

const s3 = getMinistackS3();

test.beforeAll(async () => {
    resetUserData();
    await provisionMinistack();
});

test.beforeEach(async () => {
    await abortAllUnfinishedUploads(s3);
    await clearBucket(s3);
});

test.afterAll(() => {
    resetUserData();
});

/** Opens a saved connection in the two-pane view; it lands on the first bucket ListBuckets
 *  returns, the default one (MINISTACK_SECOND_BUCKET sorts after it on purpose). */
async function openConnection(page: Page, name: string, firstRow: string): Promise<void> {
    await page.locator(`${rowByName(name)} ${sel.connectionRowOpen}`).click();
    await openExplorerView(page);
    await expect(page.locator(sel.feRow(firstRow))).toBeVisible({ timeout: 20_000 });
}

async function connectAndOpen(page: Page, name: string, firstRow: string): Promise<void> {
    await createConnection(page, { name });
    await openConnection(page, name, firstRow);
}

/** Every request the renderer sends MiniStack from here on, in the order sent. 'request', not
 *  'requestfinished': an upload's PUT never reached the latter. */
function recordMinistackRequests(page: Page): Request[] {
    const seen: Request[] = [];
    page.on('request', request => {
        if (request.url().startsWith(MINISTACK_ENDPOINT)) seen.push(request);
    });
    return seen;
}

test.describe('S3 in the desktop app (MiniStack)', () => {
    test('connection Test lists the buckets, and the saved connection opens on the seeded objects',
        async ({ appPage }) => {
            await seedBucket(s3, ['docs/readme.txt', 'seed.txt']);
            const name = 'desktop s3 browse';

            await openNewConnectionDialog(appPage, 'other');
            await fillConnectionForm(appPage, validMinistackValues({ name }));
            await clickTestConnection(appPage);
            await expect(appPage.locator(sel.testPositiveIcon)).toBeVisible({ timeout: 20_000 });
            await expect.soft(appPage.locator(sel.bucketList)).toContainText(MINISTACK_DEFAULT_BUCKET);

            await clickSave(appPage);
            await expect(appPage.locator(rowByName(name))).toBeVisible();
            await dismissToasts(appPage);

            await openConnection(appPage, name, 'seed.txt');
            await expect.soft(appPage.locator(sel.feRow('docs'))).toBeVisible();
        });

    test.describe('multipart', () => {
        let marked: MarkedFile | undefined;

        test.beforeAll(() => {
            marked = writeMarkedFile('sv-desktop-multipart-');
        });

        test.afterAll(() => marked?.remove());

        // CompleteMultipartUpload needs every part's ETag, read off the UploadPart response.
        // A page under CORS reads that header only if the bucket exposes it; this bucket has
        // no CORS rules at all.
        test('a file above the threshold is assembled from its parts', async ({ appPage }) => {
            test.setTimeout(120_000);
            await seedBucket(s3, ['seed.txt']);
            await connectAndOpen(appPage, 'desktop s3 multipart', 'seed.txt');
            const sent = recordMinistackRequests(appPage);

            await appPage.locator(FE_UPLOAD_TRIGGER).click();
            await appPage.locator(sel.fileUploadInput).setInputFiles(marked!.file);

            await expect.poll(() => listKeys(s3), { timeout: 90_000 }).toEqual(['big.bin', 'seed.txt']);
            await expectAssembled(s3, 'big.bin');
            // The bytes alone would pass a single PutObject too.
            expect.soft(sent.filter(r => r.method() === 'PUT' && r.url().includes('partNumber=')).length,
                'UploadPart requests').toBeGreaterThan(1);
            expect.soft(sent.filter(r => r.method() === 'POST' && r.url().includes('uploadId=')),
                'CompleteMultipartUpload requests').toHaveLength(1);
        });
    });

    // Main writes the copy and asks the system to open it; the system's half is stubbed, or the run
    // would start a program on the runner.
    test('Open with default app hands the system a copy, and is left out for a page', async ({ appPage, electronApp }) => {
        await seedBucket(s3, ['page.html', 'seed.txt']);
        await electronApp.evaluate(({ shell }) => {
            const opened: string[] = [];
            (globalThis as unknown as { openedCopies: string[] }).openedCopies = opened;
            shell.openPath = async file => { opened.push(file); return ''; };
        });
        await connectAndOpen(appPage, 'desktop s3 default app', 'seed.txt');

        await appPage.locator(sel.feRow('page.html')).dblclick();
        await expect(appPage.getByTestId('viewer-name')).toHaveText('page.html');
        await expect.soft(appPage.getByTestId('viewer-default-app')).toHaveCount(0);
        await expect.soft(appPage.getByTestId('viewer-open-tab')).toHaveCount(0);

        await appPage.getByTestId('viewer-next').click();
        await expect(appPage.getByTestId('viewer-name')).toHaveText('seed.txt');
        await expect.soft(appPage.getByTestId('viewer-open-tab')).toHaveAttribute('aria-label', 'Open in browser');
        await appPage.getByTestId('viewer-default-app').click();

        await expect(appPage.getByText('Opened a copy of seed.txt.')).toBeVisible({ timeout: 15_000 });
        const opened = await electronApp.evaluate(() => (globalThis as unknown as { openedCopies: string[] }).openedCopies);
        expect(opened.map(file => path.basename(file))).toEqual(['seed.txt']);
        expect(fs.readFileSync(opened[0], 'utf8')).toBe(await getObjectBody(s3, 'seed.txt'));
    });

    // One file lands in Downloads through main's downloads:save, as several do.
    // Downloads is pointed at a temporary folder, so the run never writes into the runner's own.
    test.describe('Download', () => {
        let downloads: string;

        /**
         * Waits for `file` to hold `body`. Main opens the file and then streams into it, so it
         * exists, empty or part-written, before the save ends: reading it as soon as it exists
         * read '' on CI now and then.
         */
        const expectWritten = (file: string, body: string) => expect.poll(
            () => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null),
            { message: `${path.basename(file)} is written in full`, timeout: 15_000 },
        ).toBe(body);

        test.beforeEach(async ({ electronApp }) => {
            downloads = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-desktop-downloads-'));
            await electronApp.evaluate(({ app }, dir) => app.setPath('downloads', dir), downloads);
        });

        test.afterEach(() => {
            fs.rmSync(downloads, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        });

        test('of one file saves it in the Downloads folder', async ({ appPage }) => {
            await seedBucket(s3, ['seed.txt']);
            await connectAndOpen(appPage, 'desktop s3 download', 'seed.txt');

            await openFileRowKebab(appPage, 'seed.txt');
            await appPage.getByRole('menuitem', { name: 'Download' }).click();

            const saved = path.join(downloads, 'seed.txt');
            await expectWritten(saved, await getObjectBody(s3, 'seed.txt'));
            expect.soft(fs.readdirSync(downloads), 'nothing else in Downloads').toEqual(['seed.txt']);
            await expect.soft(appPage.getByText('Saved seed.txt to Downloads')).toBeVisible();
        });

        test('of a folder saves its files with their subfolders', async ({ appPage }) => {
            await seedBucket(s3, ['docs/readme.txt', 'docs/sub/notes.txt']);
            await connectAndOpen(appPage, 'desktop s3 folder download', 'docs');

            await openFileRowKebab(appPage, 'docs');
            await appPage.getByRole('menuitem', { name: 'Download' }).click();
            await appPage.getByRole('button', { name: 'Save to Downloads' }).click();

            const readme = path.join(downloads, 'docs', 'readme.txt');
            const notes = path.join(downloads, 'docs', 'sub', 'notes.txt');
            await expectWritten(readme, await getObjectBody(s3, 'docs/readme.txt'));
            await expectWritten(notes, await getObjectBody(s3, 'docs/sub/notes.txt'));
            await expect.soft(appPage.getByText(/Saved .*docs.* \(2 files\) to Downloads/)).toBeVisible();
        });
    });

    test('Copy and Paste onto a folder, then Delete the original', async ({ appPage }) => {
        await seedBucket(s3, ['docs/readme.txt', 'out/.placeholder']);
        await connectAndOpen(appPage, 'desktop s3 copy', 'docs');
        await appPage.locator(sel.feRow('docs')).dblclick();
        await expect(appPage.locator(sel.feRow('readme.txt'))).toBeVisible({ timeout: 20_000 });

        await openFileRowKebab(appPage, 'readme.txt');
        await appPage.getByRole('menuitem', { name: 'Copy' }).click();
        await openFolderNodeKebab(appPage, 'out');
        await appPage.getByRole('menuitem', { name: 'Paste' }).click();

        await expect.poll(() => listKeys(s3), { timeout: 15_000 })
            .toEqual(['docs/readme.txt', 'out/.placeholder', 'out/readme.txt']);
        expect.soft(await getObjectBody(s3, 'out/readme.txt')).toBe('seed:docs/readme.txt');

        await appPage.locator(sel.feRowCheckbox('readme.txt')).click();
        await appPage.locator(`${sel.feActionDelete} button`).click();
        await sendHeldDelete(appPage);

        await expect.poll(() => listKeys(s3), { timeout: 15_000 })
            .toEqual(['out/.placeholder', 'out/readme.txt']);
        await expect(appPage.locator(sel.feRow('readme.txt'))).toHaveCount(0);
    });

    // The form values of assume-role-aws-flow.spec.ts: an AWS hostname is what enables the
    // switch on the 'other' provider, and the host rules send it and sts.amazonaws.com to
    // MiniStack. http:// so the SDK and StsService's derived STS endpoint both stay on
    // MiniStack's HTTP-only port.
    test('assume-role Test connection succeeds against MiniStack STS', async ({ appPage }) => {
        await openNewConnectionDialog(appPage);
        await fillConnectionForm(appPage, {
            ...validMinistackValues({ name: 'desktop s3 assume-role', endpoint: 'http://s3.amazonaws.com' }),
            assumeRole: true,
            roleArn: MINISTACK_ROLE_ARN,
        });
        // MiniStack would list the buckets with the base keys alone, so the call itself is the proof.
        const assumeRole = appPage.waitForRequest(r => (r.postData() ?? '').includes('Action=AssumeRole'));

        await clickTestConnection(appPage);

        expect((await (await assumeRole).response())?.status(), 'AssumeRole status').toBe(200);
        await expect(appPage.locator(sel.testPositiveIcon)).toBeVisible({ timeout: 20_000 });
        await expect(appPage.locator(sel.bucketList)).toContainText(MINISTACK_DEFAULT_BUCKET);
    });

    /**
     * A toolbar upload in one PUT, and the CORS-relevant fact recorded on the S3 wire. A page
     * under CORS sends `Origin` on every cross-origin request; MiniStack may well answer CORS
     * permissively, so a passing upload proves nothing by itself. Whether a preflight was sent
     * is proved server-side, in electron-webdav.spec.ts; Playwright may not report preflights as
     * page requests at all.
     */
    test('a small file uploads in one PUT, and no S3 request carries an Origin header', async ({ appPage }) => {
        await seedBucket(s3, ['seed.txt']);
        await connectAndOpen(appPage, 'desktop s3 upload', 'seed.txt');
        // From here, not before: Save starts an exposure check that leaving the connections page
        // aborts, and an aborted request reports only the renderer's provisional headers.
        const sent = recordMinistackRequests(appPage);

        await pickFiles(appPage, [{ name: 'hello.txt', content: 'desktop says hi' }], { trigger: FE_UPLOAD_TRIGGER });

        await expect.poll(() => listKeys(s3), { timeout: 15_000 }).toEqual(['hello.txt', 'seed.txt']);
        expect.soft(await getObjectBody(s3, 'hello.txt')).toBe('desktop says hi');

        const wire = await Promise.all(sent.map(async request => ({
            line: `${request.method()} ${request.url()}`,
            headers: await request.allHeaders(),
        })));

        expect.soft(wire.filter(r => r.line.startsWith('PUT ')).map(r => r.line), 'PUTs').toHaveLength(1);
        // Not vacuous: allHeaders() returned what went on the wire, not the provisional headers,
        // which would leave out an Origin the network stack adds. Only the wire set has Host.
        expect(wire.filter(r => !('authorization' in r.headers)).map(r => r.line), 'unsigned S3 requests')
            .toEqual([]);
        expect(wire.filter(r => !('host' in r.headers)).map(r => r.line), 'requests without wire headers')
            .toEqual([]);
        expect.soft(wire.filter(r => r.line.startsWith('OPTIONS ')).map(r => r.line), 'preflights reported')
            .toEqual([]);
        expect.soft(wire.filter(r => 'origin' in r.headers).map(r => `${r.line} origin=${r.headers['origin']}`),
            'S3 requests that carried an Origin header').toEqual([]);
    });
});
