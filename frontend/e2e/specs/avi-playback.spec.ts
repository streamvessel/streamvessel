import { readFileSync } from 'node:fs';
import path from 'node:path';
import { PutObjectCommand } from '@aws-sdk/client-s3';
import { test, expect } from '../fixtures/extension';
import { clearBucket } from '../helpers/s3';
import { sel } from '../helpers/selectors';
import { MINISTACK_DEFAULT_BUCKET } from '../fixtures/ministack';
import { DESKTOP_VIEWPORT } from '../fixtures/constants';
import { AVI_FIXTURES, diagnostics, openClip, playUntilPainted, settled } from '../helpers/avi';

/** Every clip, seeded before each test; `e2e/fixtures/viewer/README.md` says how each was made. */
const CLIPS = {
    xvid: { key: 'clip.avi', fixture: 'xvid-mp3.avi' },
    camera: { key: 'MVI_0500.AVI', fixture: 'mjpeg-pcm.avi' },
    cinepak: { key: 'old.avi', fixture: 'cinepak.avi' },
};

/**
 * AVIs, which no browser's `<video>` opens, played by avbridge in the viewer window. This is the
 * path that has to hold under the extension's CSP: the package's lazy chunk, libav.js's module
 * worker and its wasm, all from `assets/libav`, with `'wasm-unsafe-eval'` and nothing remote.
 */
test.describe('AVI playback (extension mode, MiniStack backend)', () => {
    test.beforeEach(async ({ s3, extensionPage }) => {
        await extensionPage.setViewportSize(DESKTOP_VIEWPORT);
        await clearBucket(s3);
        for (const { key, fixture } of Object.values(CLIPS)) {
            await s3.send(new PutObjectCommand({
                Bucket: MINISTACK_DEFAULT_BUCKET, Key: key, ContentType: 'video/x-msvideo',
                Body: readFileSync(path.join(AVI_FIXTURES, fixture)),
            }));
        }
    });

    test('decodes an Xvid AVI in software, paints its frames, and stops when the window closes', async ({ extensionPage, openSeededExplorerView }) => {
        await openSeededExplorerView();
        const player = await openClip(extensionPage, CLIPS.xvid.key);
        await playUntilPainted(player);

        const d = await diagnostics(player);
        expect.soft(d.strategy).toBe('fallback');
        expect.soft(d.videoCodec).toBe('mpeg4');
        // Attached outside the template, so no component style sizes it: it once sat 150 px tall.
        expect.soft((await player.boundingBox())?.height ?? 0).toBeGreaterThan(400);

        await extensionPage.keyboard.press('Escape');
        await expect(extensionPage.locator('avbridge-player')).toHaveCount(0);
    });

    // Motion JPEG with 8-bit PCM: only the libav build of StreamVessel's avbridge fork decodes it, so
    // this is what shows that build is the one served from assets/libav.
    test('plays a camera AVI, Motion JPEG with 8-bit PCM', async ({ extensionPage, openSeededExplorerView }) => {
        await openSeededExplorerView();
        const player = await openClip(extensionPage, CLIPS.camera.key);
        await playUntilPainted(player);

        expect.soft((await diagnostics(player)).videoCodec).toBe('mjpeg');
    });

    // The viewer window's Next and Previous replace the player. A played file's teardown once broke
    // every video after it; avbridge's own lifecycle tests cover the library, this the window.
    test('plays a video again after Next and back', async ({ extensionPage, openSeededExplorerView }) => {
        await openSeededExplorerView();
        const xvid = await openClip(extensionPage, CLIPS.xvid.key);
        await playUntilPainted(xvid);
        // Some seconds in: a clip only just started freed nothing that mattered.
        await expect.poll(() => xvid.evaluate(el => (el as unknown as HTMLMediaElement).currentTime),
            { timeout: 15_000 }).toBeGreaterThan(3);

        await extensionPage.getByTestId('viewer-next').click();
        await settled(extensionPage);
        await extensionPage.getByTestId('viewer-previous').click();
        await settled(extensionPage);
        await playUntilPainted(xvid);
    });

    // Players replaced faster than they open: each must still let the next one play.
    test('plays a video after Next and Previous pressed in quick succession', async ({ extensionPage, openSeededExplorerView }) => {
        await openSeededExplorerView();
        const xvid = await openClip(extensionPage, CLIPS.xvid.key);
        for (let round = 0; round < 4; round++) {
            await playUntilPainted(xvid);
            // As many back as on: each round ends where it began.
            for (const button of ['viewer-next', 'viewer-next', 'viewer-previous', 'viewer-next', 'viewer-previous', 'viewer-previous']) {
                await extensionPage.getByTestId(button).click();
                // eslint-disable-next-line playwright/no-wait-for-timeout -- the gap between presses is the test
                await extensionPage.waitForTimeout(80 + 70 * round);
            }
            await settled(extensionPage);
        }
        await playUntilPainted(xvid);
        expect.soft((await diagnostics(xvid)).videoCodec).toBe('mpeg4');
    });

    // Not in our libav build: avbridge would play its sound, if it had any, over black.
    test('says it cannot decode a Cinepak AVI, and offers it to download', async ({ extensionPage, openSeededExplorerView }) => {
        await openSeededExplorerView();
        await extensionPage.locator(sel.feRow(CLIPS.cinepak.key)).dblclick();

        await expect(extensionPage.getByTestId('viewer-state-error')).toBeVisible({ timeout: 30_000 });
        await expect.soft(extensionPage.getByTestId('viewer-state-title')).toHaveText("Can't play this video");
        // avbridge's own message names its build script; the viewer names the codec instead.
        await expect.soft(extensionPage.getByTestId('viewer-state-reason')).toContainText("can't decode (cinepak");
        await expect.soft(extensionPage.getByTestId('viewer-state-reason')).not.toContainText('build-libav');
        await expect.soft(extensionPage.getByTestId('viewer-state-download')).toBeVisible();
        await expect.soft(extensionPage.locator('avbridge-player')).toHaveCount(0);
    });
});
