import { readFileSync } from 'node:fs';
import path from 'node:path';
import { PutObjectCommand } from '@aws-sdk/client-s3';
import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures/extension';
import { clearBucket } from '../helpers/s3';
import { sel } from '../helpers/selectors';
import { MINISTACK_DEFAULT_BUCKET } from '../fixtures/ministack';
import { DESKTOP_VIEWPORT } from '../fixtures/constants';

const PHOTO = 'photo.jpg';
const IMAGE = '[data-testid="image-viewer-img"]';

/** The image's laid-out box and the content area's, once the image has decoded. */
async function measure(page: Page) {
    const image = page.locator(IMAGE);
    const rect = await image.boundingBox();
    const area = await page.getByTestId('image-stage').boundingBox();
    expect(rect, 'image is laid out').not.toBeNull();
    expect(area, 'content area is laid out').not.toBeNull();
    return { rect: rect!, area: area! };
}

/**
 * The image viewer as a pan/zoom surface in the window's content area: a 6000×4000
 * JPEG fits the area whatever the screen, and zooming changes its scale. Extension mode against
 * MiniStack, so the image is read through the SDK path as a user's would be.
 */
test.describe('Image viewer (extension mode, MiniStack backend)', () => {
    test.beforeEach(async ({ s3, extensionPage }) => {
        await extensionPage.setViewportSize(DESKTOP_VIEWPORT);
        await clearBucket(s3);
        await s3.send(new PutObjectCommand({
            Bucket: MINISTACK_DEFAULT_BUCKET, Key: PHOTO, ContentType: 'image/jpeg',
            Body: readFileSync(path.join(__dirname, '..', 'fixtures', 'viewer', 'photo-6000x4000.jpg')),
        }));
    });

    for (const viewport of [{ width: 1366, height: 768, showsDetails: true }, { width: 390, height: 844, showsDetails: false }]) {
        test(`fits a large JPEG to a ${viewport.width}×${viewport.height} screen, and zooms`, async ({ extensionPage, openSeededExplorerView }) => {
            await openSeededExplorerView();
            await extensionPage.locator(sel.feRow(PHOTO)).dblclick();
            await expect(extensionPage.getByTestId('viewer-name')).toHaveText(PHOTO);
            await extensionPage.setViewportSize({ width: viewport.width, height: viewport.height });

            await expect.poll(() => extensionPage.locator(IMAGE)
                .evaluate((img: HTMLImageElement) => img.naturalWidth), { timeout: 15_000 }).toBeGreaterThan(0);
            await expect(extensionPage.getByTestId('viewer-loading')).toHaveCount(0);
            await expect.soft(extensionPage.locator(IMAGE)).toHaveAttribute('alt', PHOTO);
            const details = extensionPage.getByTestId('viewer-chip-details');
            await expect.soft(details).toHaveText('6000 × 4000');
            // A phone's header has no room for it beside the actions, which it ran under.
            await expect.soft(details).toBeVisible({ visible: viewport.showsDetails });
            // Never hover-only: the toolbar is there on a phone, where nothing hovers.
            await expect(extensionPage.getByTestId('image-toolbar')).toBeVisible();

            // Fitted once the area has its new size: whole, and filling it on one axis.
            await expect.poll(async () => {
                const { rect, area } = await measure(extensionPage);
                return Math.min(Math.abs(rect.width - area.width), Math.abs(rect.height - area.height));
            }).toBeLessThan(2);
            const { rect: fitted, area } = await measure(extensionPage);
            expect.soft(fitted.x).toBeGreaterThanOrEqual(area.x - 1);
            expect.soft(fitted.y).toBeGreaterThanOrEqual(area.y - 1);
            expect.soft(fitted.x + fitted.width).toBeLessThanOrEqual(area.x + area.width + 1);
            expect.soft(fitted.y + fitted.height).toBeLessThanOrEqual(area.y + area.height + 1);
            expect.soft(fitted.x + fitted.width).toBeLessThanOrEqual(viewport.width + 1);
            expect.soft(fitted.y + fitted.height).toBeLessThanOrEqual(viewport.height + 1);
            const fittedZoom = await extensionPage.getByTestId('image-zoom').textContent();

            await extensionPage.getByTestId('image-zoom-in').click();

            await expect(extensionPage.getByTestId('image-zoom')).not.toHaveText(fittedZoom ?? '');
            const { rect: zoomed } = await measure(extensionPage);
            expect(zoomed.width).toBeGreaterThan(fitted.width * 1.2);

            // A double-click is 1:1 at the natural size, and another fits it again.
            await extensionPage.getByTestId('image-fit').click();
            await extensionPage.getByTestId('image-stage').dblclick({ position: { x: 40, y: 40 } });
            await expect(extensionPage.getByTestId('image-zoom')).toHaveText('100%');
            expect((await measure(extensionPage)).rect.width).toBeCloseTo(6000, 0);
        });
    }

    // A photo stored as application/octet-stream downloaded instead of opening: the tab's
    // link now asks the bucket for the file's own type, shown inline.
    test('opens an image stored as octet-stream in a new tab, not as a download', async ({ extensionPage, openSeededExplorerView, s3 }) => {
        await s3.send(new PutObjectCommand({
            Bucket: MINISTACK_DEFAULT_BUCKET, Key: PHOTO, ContentType: 'application/octet-stream',
            Body: readFileSync(path.join(__dirname, '..', 'fixtures', 'viewer', 'photo-6000x4000.jpg')),
        }));
        await openSeededExplorerView();
        await extensionPage.locator(sel.feRow(PHOTO)).dblclick();
        await expect(extensionPage.getByTestId('image-toolbar')).toBeVisible({ timeout: 15_000 });

        const context = extensionPage.context();
        const [tab] = await Promise.all([context.waitForEvent('page'), extensionPage.getByTestId('viewer-open-tab').click()]);
        await expect.poll(() => tab.evaluate(() => document.contentType).catch(() => ''), { timeout: 15_000 })
            .toBe('image/jpeg');
        await tab.close();
    });

    // Answered with its stored text/html, a tab ran the file's scripts on the bucket's origin; its
    // link is an attachment now, which only repeated Download.
    test('offers an HTML file for download and not in a tab', async ({ extensionPage, openSeededExplorerView, s3 }) => {
        await s3.send(new PutObjectCommand({
            Bucket: MINISTACK_DEFAULT_BUCKET, Key: 'page.html', ContentType: 'text/html',
            Body: '<html><script>document.title = "ran"</script></html>',
        }));
        await openSeededExplorerView();
        await extensionPage.locator(sel.feRow('page.html')).dblclick();
        await expect(extensionPage.getByTestId('viewer-name')).toHaveText('page.html');

        await expect(extensionPage.getByTestId('viewer-download')).toBeVisible();
        await expect(extensionPage.getByTestId('viewer-open-tab')).toHaveCount(0);
    });
});
