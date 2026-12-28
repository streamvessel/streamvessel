import { readFileSync } from 'node:fs';
import path from 'node:path';
import { PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import type { Locator, Page } from '@playwright/test';
import { test, expect } from '../fixtures/extension';
import { clearBucket } from '../helpers/s3';
import { sel } from '../helpers/selectors';
import { MINISTACK_DEFAULT_BUCKET } from '../fixtures/ministack';
import { DESKTOP_VIEWPORT } from '../fixtures/constants';

const FIXTURES = path.join(__dirname, '..', 'fixtures', 'viewer');
const CONTENT = '[data-testid="viewer-content"]';
const LARGE_LINE = 'a line of a large text file\n';
const BROKEN_WEBM = 'this is not a webm file, whatever its name says\n'.repeat(64);

interface Seeded { key: string; body: Buffer | string; contentType: string }

interface Viewed extends Seeded {
    ready: (page: Page) => Promise<void>;
    /**
     * What must sit inside the content area, which clips what overflows it: a video taller than
     * the area loses its controls, and a button past its edge is lost, while the window still fits.
     */
    inArea?: (page: Page) => Locator;
}

const video = (page: Page) => page.locator(CONTENT + ' video');

/**
 * One file per viewer, named so the Explorer's default order is this one. The 9:16 clip is
 * the case that used to put its controls below the screen; the 4000×3000 photo the one that
 * used to be shown at a fraction of the window.
 */
const FILES: Viewed[] = [
    {
        key: 'a-notes.txt', body: 'notes for the viewer shell\n'.repeat(400), contentType: 'text/plain',
        ready: page => expect(page.locator('.monaco-editor').first()).toContainText('notes for the viewer shell'),
    },
    {
        key: 'b-photo.png', body: readFileSync(path.join(FIXTURES, 'photo-4000x3000.png')), contentType: 'image/png',
        ready: page => expect.poll(() => page.locator(CONTENT + ' img')
            .evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0),
    },
    {
        key: 'c-portrait.webm', body: readFileSync(path.join(FIXTURES, 'portrait-9x16.webm')), contentType: 'video/webm',
        ready: videoLoaded, inArea: video,
    },
    {
        key: 'd-landscape.webm', body: readFileSync(path.join(FIXTURES, 'landscape-16x9.webm')), contentType: 'video/webm',
        ready: videoLoaded, inArea: video,
    },
    {
        key: 'e-tone.mp3', body: readFileSync(path.join(FIXTURES, 'tone.mp3')), contentType: 'audio/mpeg',
        ready: page => audioCardLoaded(page), inArea: video,
    },
    {
        key: 'f-doc.pdf', body: readFileSync(path.join(FIXTURES, 'one-page.pdf')), contentType: 'application/pdf',
        // Rendered by pdf.js inside the sandboxed frame, not just a frame that raised no error.
        ready: page => expect(page.frameLocator('[data-testid="pdf-viewer-frame"]').locator('#pageCount'))
            .toHaveText('/ 1', { timeout: 15_000 }),
    },
    {
        // Vorbis in Ogg: no picture, so the audio card, whether it was routed as audio or found out.
        key: 'g-soundtrack.ogg', body: readFileSync(path.join(FIXTURES, 'soundtrack.ogg')), contentType: 'audio/ogg',
        ready: page => audioCardLoaded(page), inArea: video,
    },
];

const fallback = (testId: string): Pick<Viewed, 'ready' | 'inArea'> => ({
    ready: async page => {
        await expect(page.getByTestId(testId)).toBeVisible({ timeout: 15_000 });
        // No spinner left over the card: it covers the buttons whatever their boxes say.
        await expect(page.getByTestId('viewer-loading')).toHaveCount(0);
    },
    inArea: page => page.getByTestId(testId).locator('button'),
});

/** The states shown in place of a viewer, named so the Explorer's default order is this one. */
const FALLBACKS: Viewed[] = [
    {
        key: 'a-plan.pptx', body: Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.alloc(32)]),
        contentType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        ...fallback('viewer-state-no-preview'),
    },
    {
        key: 'b-broken.webm', body: BROKEN_WEBM, contentType: 'video/webm',
        ...fallback('viewer-state-error'),
        // A real media error: the player's own heading, and the file offered both ways.
        ready: async page => {
            await fallback('viewer-state-error').ready(page);
            await expect.soft(page.getByTestId('viewer-state-title')).toHaveText("This browser can't play this file (WEBM)");
            await expect.soft(page.getByTestId('viewer-state-download')).toBeVisible();
            await expect.soft(page.getByTestId('viewer-state-open-tab')).toBeVisible();
        },
    },
    {
        // Past the editor's 5 MiB guard, so it asks before reading any of it.
        key: 'c-large.txt', body: LARGE_LINE.repeat(Math.ceil(6 * 1024 * 1024 / LARGE_LINE.length)), contentType: 'text/plain',
        ...fallback('text-size-guard'),
    },
];

/** The two sizes tested: a laptop and a phone. */
const LAPTOP = { width: 1366, height: 768 };
const PHONE = { width: 390, height: 844 };

const VIEWPORTS = [
    { width: 2560, height: 1440 },
    { width: 1920, height: 1080 },
    LAPTOP,
    { width: 768, height: 1024 },
    PHONE,
];

type Step = 'viewer-next' | 'viewer-previous';

/** Each size walks the folder the other way from the one before, so Previous is walked too. */
function walksFor(viewports: typeof VIEWPORTS, files: Viewed[]) {
    return viewports.map((viewport, round) => {
        const step: Step = round % 2 === 0 ? 'viewer-next' : 'viewer-previous';
        const ordered = step === 'viewer-next' ? files : [...files].reverse();
        return { viewport, step, visits: ordered.map((file, index) => ({ file, step: index === 0 ? null : step })) };
    });
}

async function seed(s3: S3Client, files: Seeded[]): Promise<void> {
    await clearBucket(s3);
    for (const file of files) {
        await s3.send(new PutObjectCommand({
            Bucket: MINISTACK_DEFAULT_BUCKET, Key: file.key, Body: file.body, ContentType: file.contentType,
        }));
    }
}

async function videoLoaded(page: Page): Promise<void> {
    await mediaLoaded(page);
    // Before its metadata a video is 300×150 whatever the clip, which would fit anywhere.
    await expect.poll(() => video(page)
        .evaluate((element: HTMLVideoElement) => element.videoHeight), { timeout: 15_000 }).toBeGreaterThan(0);
}

/** The audio card, with its player loaded inside it: never an empty video box. */
async function audioCardLoaded(page: Page): Promise<void> {
    await expect(page.locator('[data-testid="audio-card"].is-card')).toBeVisible();
    await mediaLoaded(page);
    await expect.soft(page.locator(`[data-testid="audio-card"].is-card :is(video, audio)`)).toHaveCount(1);
}

/** The player has its metadata (HAVE_METADATA), and the window's spinner is gone. */
async function mediaLoaded(page: Page): Promise<void> {
    await expect.poll(() => page.locator(`${CONTENT} :is(video, audio)`)
        .evaluate((media: HTMLMediaElement) => media.readyState), { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
    await expect(page.getByTestId('viewer-loading')).toHaveCount(0);
}

const VIEWER_WINDOW = '.p-dialog.sv-viewer-window';

async function walkAll(page: Page, walks: ReturnType<typeof walksFor>): Promise<void> {
    for (const { viewport, step, visits } of walks) {
        await page.setViewportSize(viewport);
        for (const visit of visits) {
            await showAndMeasure(page, visit.file, visit.step, viewport);
        }
        await expect.soft(page.getByTestId(step),
            `${viewport.width}×${viewport.height}: at the end of the folder`).toBeDisabled();
    }
}

/** Steps to the file (or stays, for the one on screen), waits for its viewer and measures the window. */
async function showAndMeasure(page: Page, file: Viewed, step: Step | null,
                              viewport: { width: number; height: number }): Promise<void> {
    if (step) {
        await page.getByTestId(step).click();
    }
    const at = `${viewport.width}×${viewport.height} ${file.key}`;
    await expect(page.getByTestId('viewer-name')).toHaveText(file.key);
    await file.ready(page);

    await expectInside(page.locator(VIEWER_WINDOW), viewport, `${at}: window`);
    await expectInside(page.getByTestId('viewer-close'), viewport, `${at}: close`);
    if (file.inArea) {
        const area = await page.getByTestId('viewer-content').boundingBox();
        const boxes = await file.inArea(page).all();
        expect.soft(boxes.length, `${at}: something to measure in the area`).toBeGreaterThan(0);
        for (const box of boxes) {
            const name = await box.evaluate(element => element.textContent?.trim() || element.tagName.toLowerCase());
            await expectInside(box, area ?? viewport, `${at}: "${name}"`);
        }
    }
    // The same header on every viewer, but for Open in new tab.
    await expect.soft(page.getByTestId('viewer-download'), `${at}: Download`).toBeVisible();
    // Left out for a file a tab cannot show.
    await expect.soft(page.getByTestId('viewer-open-tab'), `${at}: Open in new tab`)
        .toHaveCount(file.key.endsWith('.pptx') ? 0 : 1);
    await expect.soft(page.getByTestId('viewer-properties'), `${at}: Properties`).toBeVisible();
}

/** `outer` is a viewport (at the origin) or a laid-out box. */
async function expectInside(box: Locator, outer: { x?: number; y?: number; width: number; height: number },
                            what: string): Promise<void> {
    const rect = await box.boundingBox();
    expect.soft(rect, `${what} is laid out`).not.toBeNull();
    if (!rect) { return; }
    const left = outer.x ?? 0;
    const top = outer.y ?? 0;
    // A pixel of slack for subpixel rounding, and none beyond it.
    expect.soft(rect.x, `${what}: left edge`).toBeGreaterThanOrEqual(left - 1);
    expect.soft(rect.y, `${what}: top edge`).toBeGreaterThanOrEqual(top - 1);
    expect.soft(rect.x + rect.width, `${what}: right edge`).toBeLessThanOrEqual(left + outer.width + 1);
    expect.soft(rect.y + rect.height, `${what}: bottom edge`).toBeLessThanOrEqual(top + outer.height + 1);
}

/**
 * The viewer window across every viewer, at the five sizes the audit measured: no
 * window, and no video with its controls, runs past the screen. Extension mode against
 * MiniStack, so every viewer reads real bytes through the SDK path.
 */
test.describe('Viewer window (extension mode, MiniStack backend)', () => {
    test.beforeEach(async ({ s3, extensionPage }) => {
        await extensionPage.setViewportSize(DESKTOP_VIEWPORT);
        await seed(s3, FILES);
    });

    // One window for every size: it is laid out by CSS alone, so a window opened at one size
    // answers a change of size.
    test('every viewer fits every screen', async ({ extensionPage, openSeededExplorerView }) => {
        test.setTimeout(120_000);
        await openSeededExplorerView();
        await extensionPage.locator(sel.feRow(FILES[0].key)).dblclick();
        await expect(extensionPage.locator(VIEWER_WINDOW)).toBeVisible();

        await walkAll(extensionPage, walksFor(VIEWPORTS, FILES));
    });

    test('walks the folder with the arrow keys and closes on Esc', async ({ extensionPage, openSeededExplorerView }) => {
        await openSeededExplorerView();
        await extensionPage.locator(sel.feRow('b-photo.png')).dblclick();
        await expect(extensionPage.getByTestId('viewer-name')).toHaveText('b-photo.png');
        await expect.soft(extensionPage.getByTestId('viewer-position')).toHaveText('2 of 7');

        await extensionPage.keyboard.press('ArrowRight');
        await expect(extensionPage.getByTestId('viewer-name')).toHaveText('c-portrait.webm');
        await extensionPage.keyboard.press('ArrowLeft');
        await extensionPage.keyboard.press('ArrowLeft');
        await expect(extensionPage.getByTestId('viewer-name')).toHaveText('a-notes.txt');
        // One window, whatever was opened in it.
        await expect(extensionPage.locator(VIEWER_WINDOW)).toHaveCount(1);

        await extensionPage.keyboard.press('Escape');
        await expect(extensionPage.locator(VIEWER_WINDOW)).toHaveCount(0);
    });

    // The menu's View opens the viewer exactly as a double-click does, Next included.
    test('opens from the row menu with the same folder to walk', async ({ extensionPage, openSeededExplorerView }) => {
        await openSeededExplorerView();

        await extensionPage.locator(sel.feRow('b-photo.png')).hover();
        await extensionPage.locator(sel.feRowMenu('b-photo.png')).click();
        await extensionPage.getByRole('menuitem', { name: 'View', exact: true }).click();

        await expect(extensionPage.getByTestId('viewer-name')).toHaveText('b-photo.png');
        await expect.soft(extensionPage.getByTestId('viewer-position')).toHaveText('2 of 7');
    });

    // The tree-table had no double-click to open a file.
    test('opens a file from the tree-table with a double-click', async ({ extensionPage, openSeeded }) => {
        await openSeeded();

        await extensionPage.locator(sel.explorerRowName('b-photo.png')).dblclick();

        await expect(extensionPage.getByTestId('viewer-name')).toHaveText('b-photo.png');
        await expect.soft(extensionPage.getByTestId('viewer-path')).toHaveText('b-photo.png');
        await expect.soft(extensionPage.getByTestId('viewer-position')).toHaveText('2 of 7');
    });
});

/** The walk above measures only viewers that show their file, never a state shown instead. */
test.describe('Viewer window fallback states (extension mode, MiniStack backend)', () => {
    test.beforeEach(async ({ s3, extensionPage }) => {
        await extensionPage.setViewportSize(DESKTOP_VIEWPORT);
        await seed(s3, FALLBACKS);
    });

    test('every fallback state fits the screen', async ({ extensionPage, openSeededExplorerView }) => {
        await openSeededExplorerView();
        await extensionPage.locator(sel.feRow(FALLBACKS[0].key)).dblclick();
        await expect(extensionPage.locator(VIEWER_WINDOW)).toBeVisible();

        await walkAll(extensionPage, walksFor([LAPTOP, PHONE], FALLBACKS));
    });
});
