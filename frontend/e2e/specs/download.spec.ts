import { readFile } from 'node:fs/promises';
import type { Download, Page } from '@playwright/test';
import { PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { test, expect } from '../fixtures/extension';
import { MINISTACK_DEFAULT_BUCKET } from '../fixtures/ministack';
import { expandFolder, openRowMenu } from '../helpers/explorer';
import { clearBucket, seedBucket } from '../helpers/s3';
import { answerSaveDialog, savedFiles } from '../helpers/save-dialog';

async function sha256(bytes: Uint8Array): Promise<string> {
    return Buffer.from(await crypto.subtle.digest('SHA-256', bytes as BufferSource)).toString('hex');
}

/** The hosts asked for anything from now on, but the storage and the stubbed analytics. */
function otherSites(page: Page): () => string[] {
    const hosts: string[] = [];
    page.context().on('request', request => {
        const { protocol, hostname } = new URL(request.url());
        if (protocol.startsWith('http') && !['127.0.0.1', 'www.google-analytics.com'].includes(hostname)) { hosts.push(hostname); }
    });
    return () => hosts;
}

test.describe('File download via row menu (extension mode, MiniStack backend)', () => {
    test.beforeEach(async ({ s3 }) => {
        await clearBucket(s3);
    });

    async function seedBig(s3: S3Client): Promise<Uint8Array> {
        // Several times what one network chunk carries, and no two stretches of it alike.
        const body = new Uint8Array(6 * 1024 * 1024 + 123);
        for (let i = 0; i < body.length; i++) { body[i] = (i * 31 + (i >> 12)) & 0xff; }
        await s3.send(new PutObjectCommand({ Bucket: MINISTACK_DEFAULT_BUCKET, Key: 'docs/big.bin', Body: body }));
        return body;
    }

    async function downloadFromMenu(page: Page, rowPath: string): Promise<Download> {
        const started = page.waitForEvent('download', { timeout: 30_000 });
        await openRowMenu(page, rowPath, 'Download');
        return started;
    }

    test('Download saves the whole file from the storage itself, and asks no other site for anything',
        async ({ extensionPage, openSeeded, s3 }) => {
            const body = await seedBig(s3);
            await openSeeded();
            const elsewhere = otherSites(extensionPage);
            const app = extensionPage.url();

            await expandFolder(extensionPage, 'docs');
            const download = await downloadFromMenu(extensionPage, 'docs/big.bin');

            expect(await sha256(await readFile(await download.path()))).toBe(await sha256(body));
            expect(download.suggestedFilename()).toBe('big.bin');
            expect(new URL(download.url()).hostname, 'Chrome fetched it, not the page').toBe('127.0.0.1');
            expect(extensionPage.url(), 'the app stays where it was').toBe(app);
            expect(elsewhere()).toEqual([]);
        });

    test('Download keeps a name with characters a header cannot hold', async ({ extensionPage, openSeeded, s3 }) => {
        const name = `Grüße, it's (1) & 100% + a;b.txt`;
        await s3.send(new PutObjectCommand({ Bucket: MINISTACK_DEFAULT_BUCKET, Key: name, Body: 'named' }));
        await openSeeded();

        const download = await downloadFromMenu(extensionPage, name);

        expect(new URL(download.url()).protocol).toBe('http:');
        expect(download.suggestedFilename()).toBe(name);
        expect(await readFile(await download.path(), 'utf8')).toBe('named');
    });

    // The two ways a server can fail a link. A click on either would save the answer as the file.
    for (const [what, answer] of [
        ['refuses signed links', { status: 403, body: '<Error/>', contentType: 'application/xml' }],
        ['ignores the wish for an attachment', { status: 200, body: 'shown', contentType: 'text/html' }],
    ] as const) {
        test(`Download reads the file itself where the storage ${what}`, async ({ extensionPage, openSeeded, s3 }) => {
            const body = await seedBig(s3);
            await openSeeded();
            const app = extensionPage.url();
            await extensionPage.route(url => url.searchParams.has('X-Amz-Signature'), route => route.fulfill(answer));

            await expandFolder(extensionPage, 'docs');
            const download = await downloadFromMenu(extensionPage, 'docs/big.bin');

            expect(download.url()).toMatch(/^blob:/);
            expect(download.suggestedFilename()).toBe('big.bin');
            expect(await sha256(await readFile(await download.path()))).toBe(await sha256(body));
            expect(extensionPage.url()).toBe(app);
        });
    }

    test('Download offers Save as for a large file the browser cannot fetch itself', async ({ extensionPage, openSeeded, s3 }) => {
        const body = await seedBig(s3);
        // Listed at 3 GB, so no such file has to be stored; its bytes stay the 6 MB ones.
        await extensionPage.route(url => url.searchParams.has('list-type'), async route => {
            const response = await route.fetch();
            await route.fulfill({ response, body: (await response.text()).replaceAll(`<Size>${body.length}</Size>`, '<Size>3000000000</Size>') });
        });
        await extensionPage.route(url => url.searchParams.has('X-Amz-Signature'), route => route.fulfill({ status: 403, body: '' }));
        await openSeeded();
        await answerSaveDialog(extensionPage);
        await expandFolder(extensionPage, 'docs');

        await openRowMenu(extensionPage, 'docs/big.bin', 'Download');
        await expect(extensionPage.getByTestId('large-file-text')).toContainText('“big.bin” is 3 GB');
        await extensionPage.getByTestId('large-file-save-as').click();

        await expect(extensionPage.getByText('Saved big.bin')).toBeVisible({ timeout: 15_000 });
        expect(await savedFiles(extensionPage)).toEqual([{ name: 'big.bin', size: body.length, sha256: await sha256(body) }]);
    });

    test('Download says it failed when the file cannot be read, and the app stays', async ({ extensionPage, openSeeded, s3 }) => {
        await seedBucket(s3, ['docs/report.txt']);
        await openSeeded();
        const app = extensionPage.url();
        await expandFolder(extensionPage, 'docs');
        await extensionPage.route(/\/docs\/report\.txt/, route => route.fulfill({ status: 403, body: '' }));

        await openRowMenu(extensionPage, 'docs/report.txt', 'Download');

        await expect(extensionPage.getByText('Download failed')).toBeVisible({ timeout: 15_000 });
        expect(extensionPage.url()).toBe(app);
    });

    test('Save as writes the whole file where the user says, and asks no other site for anything',
        async ({ extensionPage, openSeeded, s3 }) => {
            const body = await seedBig(s3);
            await openSeeded();
            await answerSaveDialog(extensionPage);
            const elsewhere = otherSites(extensionPage);

            await expandFolder(extensionPage, 'docs');
            await openRowMenu(extensionPage, 'docs/big.bin', 'Save as…');

            await expect(extensionPage.getByText('Saved big.bin')).toBeVisible({ timeout: 15_000 });
            expect(await savedFiles(extensionPage)).toEqual([{ name: 'big.bin', size: body.length, sha256: await sha256(body) }]);
            expect(elsewhere()).toEqual([]);
        });

    test('Save as says it failed, and leaves no empty file', async ({ extensionPage, openSeeded, s3 }) => {
        await seedBucket(s3, ['docs/report.txt']);
        await openSeeded();
        await answerSaveDialog(extensionPage);
        await expandFolder(extensionPage, 'docs');
        // Refused by the storage once the file has been picked.
        await extensionPage.route(/\/docs\/report\.txt/, route => route.fulfill({ status: 403, body: '' }));

        await openRowMenu(extensionPage, 'docs/report.txt', 'Save as…');

        await expect(extensionPage.getByText('Download failed')).toBeVisible({ timeout: 15_000 });
        expect(await savedFiles(extensionPage)).toEqual([]);
    });
});
