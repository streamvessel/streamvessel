import { readFileSync } from 'node:fs';
import path from 'node:path';
import { PutObjectCommand } from '@aws-sdk/client-s3';
import type { Request } from '@playwright/test';
import { test, expect } from '../fixtures/extension';
import { expandFolder, openRowMenu } from '../helpers/explorer';
import { clearBucket } from '../helpers/s3';
import { MINISTACK_DEFAULT_BUCKET } from '../fixtures/ministack';

const CLIP = readFileSync(path.join(__dirname, '../fixtures/viewer/landscape-16x9.webm'));

/** A request the AWS SDK signed in its headers: a GetObject the page made through JavaScript. */
const sdkRead = (request: Request, key: string) => request.method() === 'GET'
    && request.url().includes(key)
    && !request.url().includes('X-Amz-Signature')
    && request.headers()['authorization'] !== undefined;

// A device connection read the whole object into a Blob before the viewer opened.
test.describe('Viewing a file without reading all of it first (extension mode, MiniStack backend)', () => {
    test.beforeEach(async ({ s3 }) => {
        await clearBucket(s3);
    });

    test('a video streams from a presigned link, with no full GetObject', async ({ extensionPage, openSeeded, s3 }) => {
        await s3.send(new PutObjectCommand({
            Bucket: MINISTACK_DEFAULT_BUCKET, Key: 'media/clip.webm',
            Body: CLIP, ContentType: 'video/webm',
        }));
        const sdkReads: string[] = [];
        extensionPage.on('request', request => {
            if (sdkRead(request, 'media/clip.webm')) { sdkReads.push(request.url()); }
        });

        await openSeeded();
        await expandFolder(extensionPage, 'media');
        const elementRead = extensionPage.waitForRequest(
            request => request.url().includes('media/clip.webm') && request.url().includes('X-Amz-Signature'),
            { timeout: 15_000 });
        await openRowMenu(extensionPage, 'media/clip.webm', 'View');

        // The element itself asks for the bytes, from the presigned link, which is what lets it
        // play before they all arrive.
        await elementRead;
        const video = extensionPage.locator('app-media-player video');
        await expect(video).toHaveAttribute('src', /media\/clip\.webm\?.*X-Amz-Signature/);
        await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.videoHeight),
            { timeout: 15_000 }).toBeGreaterThan(0);
        expect(sdkReads).toEqual([]);
    });

    test('a text file over the guard asks first, then shows only its head, read-only', async ({ extensionPage, openSeeded, s3 }) => {
        const line = 'a line of a large log file\n';
        await s3.send(new PutObjectCommand({
            Bucket: MINISTACK_DEFAULT_BUCKET, Key: 'logs/big.txt',
            Body: line.repeat(Math.ceil(6 * 1024 * 1024 / line.length)), ContentType: 'text/plain',
        }));
        const ranges: string[] = [];
        extensionPage.on('request', request => {
            if (request.url().includes('logs/big.txt') && request.method() === 'GET') {
                ranges.push(request.headers()['range'] ?? 'none');
            }
        });

        await openSeeded();
        await expandFolder(extensionPage, 'logs');
        await openRowMenu(extensionPage, 'logs/big.txt', 'View');

        await expect(extensionPage.getByTestId('text-size-guard')).toBeVisible();
        expect(ranges, 'nothing is read before the user chooses').toEqual([]);

        await extensionPage.getByTestId('text-open-partial').click();

        await expect(extensionPage.getByTestId('editor-readonly-banner')).toContainText('Showing only the first');
        await expect(extensionPage.locator('ngx-monaco-editor')).toContainText('a line of a large log file');
        await expect(extensionPage.getByRole('button', { name: 'Allow edit' })).toHaveCount(0);
        expect(ranges).toEqual(['bytes=0-1048575']);
    });
});
