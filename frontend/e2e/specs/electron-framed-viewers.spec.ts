import { readFileSync } from 'node:fs';
import path from 'node:path';
import { PutObjectCommand } from '@aws-sdk/client-s3';
import type { Frame, Page } from '@playwright/test';
import { test, expect, resetUserData } from '../fixtures/electron-app';
import { MINISTACK_DEFAULT_BUCKET } from '../fixtures/ministack';
import { rowByName, sel } from '../helpers/selectors';
import { createConnection } from '../helpers/connection-dialog';
import { openExplorerView } from '../helpers/explorer';
import { clearBucket, getMinistackS3 } from '../helpers/s3';
import { provisionMinistack } from '../helpers/ministack-provision';
import { expectFrameIsolated, frameReachOf, viewerProcesses } from '../helpers/framed-viewers';

/**
 * On desktop an image or a video is drawn in a sandboxed frame served from sv-viewer:,
 * so a file that breaks a native decoder runs in a renderer of its own, which holds no
 * `electronAPI`. Spike 1 measured that placement; this holds the shipped viewers to it,
 * on a device connection against MiniStack, where the frame loads S3's presigned link.
 */

const FIXTURES = path.join(__dirname, '..', 'fixtures', 'viewer');
const s3 = getMinistackS3();

test.beforeAll(async () => {
    resetUserData();
    await provisionMinistack();
    await clearBucket(s3);
    await s3.send(new PutObjectCommand({
        Bucket: MINISTACK_DEFAULT_BUCKET, Key: 'photo.png', ContentType: 'image/png',
        Body: readFileSync(path.join(FIXTURES, 'photo-4000x3000.png')),
    }));
    await s3.send(new PutObjectCommand({
        Bucket: MINISTACK_DEFAULT_BUCKET, Key: 'clip.webm', ContentType: 'video/webm',
        Body: readFileSync(path.join(FIXTURES, 'landscape-16x9.webm')),
    }));
});

test.afterAll(async () => {
    await clearBucket(s3);
    resetUserData();
});

/** Opens `name` and returns its viewer frame, held to the sandbox the PDF frame keeps. */
async function openFramed(page: Page, name: string, testId: string): Promise<Frame> {
    await expect(page.locator(sel.feRow(name))).toBeVisible({ timeout: 15_000 });
    await page.locator(sel.feRow(name)).dispatchEvent('dblclick');
    const element = page.getByTestId(testId);
    await expect(element).toBeAttached({ timeout: 15_000 });
    // Exactly scripts: no allow-same-origin, no allow-modals, and no allow attribute.
    await expect.soft(element).toHaveAttribute('sandbox', 'allow-scripts');
    expect.soft(await element.getAttribute('allow')).toBeNull();
    const frame = (await (await element.elementHandle())!.contentFrame())!;
    // The frame is attached at about:blank and only then loads its page.
    await expect.poll(() => frame.url()).toMatch(/^sv-viewer:\/\/pdf\/assets\/media-viewer\/(image|media)\.html$/);
    return frame;
}

test('an image and a video open in sandboxed frames of their own process, with no bridge, and the video seeks',
    async ({ appPage, electronApp }) => {
        const name = 'framed viewers';
        await createConnection(appPage, { name });
        await appPage.locator(`${rowByName(name)} ${sel.connectionRowOpen}`).click();
        await openExplorerView(appPage);
        expect(await appPage.evaluate(() => typeof (window as unknown as { electronAPI?: unknown }).electronAPI),
            'the page itself has the bridge, so the probe tells the two apart').toBe('object');

        // The image: the frame decodes it, and the app places it from the size it reports.
        const image = await openFramed(appPage, 'photo.png', 'image-viewer-frame');
        await expect(appPage.locator('[data-testid="image-viewer-img"]')).toHaveCount(0);
        await expect.poll(() => image.evaluate(() => (document.getElementById('element') as HTMLImageElement).naturalWidth),
            { timeout: 15_000 }).toBe(4000);
        await expect(appPage.getByTestId('viewer-chip-details')).toHaveText('4000 × 3000');
        await expect(appPage.getByTestId('viewer-loading')).toHaveCount(0);
        // Zoom is still the app's: its toolbar drives the frame's element.
        const width = () => image.evaluate(() => (document.getElementById('element') as HTMLImageElement).getBoundingClientRect().width);
        const fitted = await width();
        await appPage.getByTestId('image-zoom-in').click();
        await expect.poll(width).toBeGreaterThan(fitted * 1.2);
        expectFrameIsolated(await frameReachOf(image), 'image frame');
        const imageProcesses = await viewerProcesses(electronApp);
        test.info().annotations.push({ type: 'image frame process', description: JSON.stringify(imageProcesses) });
        expect(imageProcesses.frames).toHaveLength(1);
        expect(imageProcesses.frames[0].processId, 'the image frame has a renderer of its own')
            .not.toBe(imageProcesses.main);

        // Previous is the video, in the same window: the keys are still the window's, since
        // the image frame takes neither the focus nor the pointer.
        await appPage.keyboard.press('ArrowLeft');
        await expect(appPage.getByTestId('viewer-name')).toHaveText('clip.webm');
        await expect(appPage.getByTestId('image-viewer-frame')).toHaveCount(0);
        const element$ = appPage.getByTestId('media-viewer-frame');
        await expect(element$).toBeAttached({ timeout: 15_000 });
        await expect.soft(element$).toHaveAttribute('sandbox', 'allow-scripts');
        expect.soft(await element$.getAttribute('allow')).toBeNull();
        const video = (await (await element$.elementHandle())!.contentFrame())!;
        await expect.poll(() => video.url()).toBe('sv-viewer://pdf/assets/media-viewer/media.html');
        await expect(appPage.locator('app-media-player video')).toHaveCount(0);
        const element = () => video.evaluate(() => {
            const v = document.getElementById('element') as HTMLVideoElement;
            return { height: v.videoHeight, duration: v.duration, src: v.currentSrc, time: v.currentTime };
        });
        await expect.poll(async () => (await element()).height, { timeout: 15_000 }).toBeGreaterThan(0);
        // S3's presigned link, loaded by the frame's element, not a copy made in the page.
        expect((await element()).src).toMatch(/clip\.webm\?.*X-Amz-Signature/);
        await expect(appPage.getByTestId('viewer-loading')).toHaveCount(0);
        await expect.soft(appPage.getByTestId('media-viewer-fullscreen')).toBeVisible();

        const duration = (await element()).duration;
        expect(duration).toBeGreaterThan(0.5);
        const target = Math.round(duration * 50) / 100;
        const seeked = await video.evaluate(time => new Promise<number>(resolve => {
            const v = document.getElementById('element') as HTMLVideoElement;
            v.addEventListener('seeked', () => resolve(v.currentTime), { once: true });
            v.currentTime = time;
        }), target);
        expect(seeked).toBeCloseTo(target, 1);

        expectFrameIsolated(await frameReachOf(video), 'video frame');
        const videoProcesses = await viewerProcesses(electronApp);
        test.info().annotations.push({ type: 'video frame process', description: JSON.stringify(videoProcesses) });
        expect(videoProcesses.frames).toHaveLength(1);
        expect(videoProcesses.frames[0].processId, 'the video frame has a renderer of its own')
            .not.toBe(videoProcesses.main);

        // Esc with the focus inside the frame still closes the window: the frame passes it on.
        await video.locator('#element').focus();
        // Not awaited: closing destroys the frame, sometimes before the key is reported as pressed,
        // and the press would then wait for the test's timeout.
        video.locator('#element').press('Escape').catch(() => undefined);
        await expect(appPage.getByTestId('media-viewer-frame')).toHaveCount(0);
    });
