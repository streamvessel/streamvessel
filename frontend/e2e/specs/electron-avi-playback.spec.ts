import { readFileSync } from 'node:fs';
import path from 'node:path';
import { PutObjectCommand } from '@aws-sdk/client-s3';
import { test, expect, resetUserData } from '../fixtures/electron-app';
import { MINISTACK_DEFAULT_BUCKET } from '../fixtures/ministack';
import { rowByName, sel } from '../helpers/selectors';
import { createConnection } from '../helpers/connection-dialog';
import { openExplorerView } from '../helpers/explorer';
import { clearBucket, getMinistackS3 } from '../helpers/s3';
import { provisionMinistack } from '../helpers/ministack-provision';
import { AVI_FIXTURES, diagnostics, openClip, playUntilPainted } from '../helpers/avi';
import { expectFrameIsolated, frameReachOf, viewerProcesses } from '../helpers/framed-viewers';

/**
 * AVIs in the desktop app. The player runs in a sandboxed frame from sv-viewer:, with avbridge,
 * bundled for it, and libav.js's loader, worker and wasm, served by that scheme, the worker started
 * from a blob: copy. The frame reaches no network; the app relays the clip's ranged reads to it.
 * So this is where a broken libav load, a CSP that refuses the wasm or a relay that answers the
 * wrong bytes would show. avi-playback.spec.ts covers the player itself, in the extension's page.
 */

const CLIPS = [
    { key: 'clip.avi', fixture: 'xvid-mp3.avi', codec: 'mpeg4' },
    { key: 'MVI_0500.AVI', fixture: 'mjpeg-pcm.avi', codec: 'mjpeg' },
];

const s3 = getMinistackS3();

test.beforeAll(async () => {
    resetUserData();
    await provisionMinistack();
    await clearBucket(s3);
    for (const { key, fixture } of CLIPS) {
        await s3.send(new PutObjectCommand({
            Bucket: MINISTACK_DEFAULT_BUCKET, Key: key, ContentType: 'video/x-msvideo',
            Body: readFileSync(path.join(AVI_FIXTURES, fixture)),
        }));
    }
});

test.afterAll(async () => {
    await clearBucket(s3);
    resetUserData();
});

test('plays an Xvid and a camera AVI from a device connection, in a sandboxed frame', async ({ appPage, electronApp }) => {
    const name = 'desktop avi';
    await createConnection(appPage, { name });
    await appPage.locator(`${rowByName(name)} ${sel.connectionRowOpen}`).click();
    await openExplorerView(appPage);

    for (const { key, codec } of CLIPS) {
        await test.step(key, async () => {
            await openClip(appPage, key);
            await expect(appPage.getByTestId('viewer-state-no-preview')).toHaveCount(0);
            const playerHolder = appPage.getByTestId('legacy-video-frame');
            await expect.soft(playerHolder).toHaveAttribute('sandbox', 'allow-scripts');
            expect.soft(await playerHolder.getAttribute('allow')).toBeNull();
            const player = playerHolder.contentFrame().locator('avbridge-player');
            await playUntilPainted(player);
            expect.soft((await diagnostics(player)).videoCodec).toBe(codec);

            const frame = (await (await playerHolder.elementHandle())!.contentFrame())!;
            expect(frame.url()).toBe('sv-viewer://pdf/assets/media-viewer/legacy.html');
            expectFrameIsolated(await frameReachOf(frame), 'AVI player frame');
            const processes = await viewerProcesses(electronApp);
            const playerFrame = processes.frames.find(f => f.url.endsWith('/legacy.html'));
            expect.soft(playerFrame, 'the player is framed').toBeDefined();
            expect.soft(playerFrame?.processId, 'the player has a renderer of its own').not.toBe(processes.main);

            await appPage.keyboard.press('Escape');
            await expect(playerHolder).toHaveCount(0);
        });
    }
});
