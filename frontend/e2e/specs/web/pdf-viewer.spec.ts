import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Frame, Page } from '@playwright/test';
import { test, expect, MOCK_CONNECTION } from '../../fixtures/web';
import { sel } from '../../helpers/selectors';
import { openExplorerView } from '../../helpers/explorer';
import { expectSandboxed, frameReach, makePdf, openPdfFrame, routePresignedPdfs } from '../../helpers/pdf';

/**
 * A PDF from an account connection is drawn by pdf.js in a sandboxed frame: an opaque
 * origin with no network, so a PDF that breaks pdf.js can reach neither the app's cookies nor /be.
 * The frame and its CSP are only real in a browser, which is why this is an e2e check.
 */

const TEXT = 'Hello from a sandboxed PDF';
const BUCKET = 'https://bucket.example';

const CONNECTION = { ...MOCK_CONNECTION, connectionName: 'pdf' };

/** Three pages and an outline, for the toolbar's page box, rotation and outline. */
const BOOK = makePdf({
    pages: ['Chapter one starts here', 'Chapter two starts here', 'Chapter three starts here'],
    outline: [{ title: 'One', page: 1 }, { title: 'Two', page: 2 }, { title: 'Three', page: 3 }],
});
const PROTECTED = readFileSync(path.join(__dirname, '../../fixtures/viewer/protected.pdf'));
const FILES: Record<string, Buffer> = { 'report.pdf': makePdf(TEXT), 'book.pdf': BOOK, 'protected.pdf': PROTECTED };

test.beforeEach(async ({ page, mockBackend }) => {
    const connectionId = mockBackend.seedConnection(CONNECTION).connectionId!;
    mockBackend.setBuckets(connectionId, ['mock-bucket']);
    mockBackend.seedListing(connectionId, 'mock-bucket', '', Object.entries(FILES).map(([key, body]) =>
        ({ bucket: 'mock-bucket', key, size: body.length, lastModified: '2026-01-01T00:00:00Z' })));
    await routePresignedPdfs(page, BUCKET, FILES);
    await page.goto(`/s3-explorer/${connectionId}`);
    await openExplorerView(page);
    await expect(page.locator(sel.feRow('report.pdf'))).toBeVisible({ timeout: 10_000 });
    await page.evaluate(() => { document.cookie = 'sv_probe=secret; path=/'; });
});

test('a PDF from an account connection renders in a frame with no access to the app', async ({ page }) => {
    const frame = await openPdfFrame(page, 'report.pdf');
    await expect(frame.locator('.textLayer')).toContainText(TEXT, { timeout: 20_000 });
    await expect.soft(frame.locator('#pageNumber')).toHaveValue('1');
    await expect.soft(frame.locator('#pageCount')).toHaveText('/ 1');
    // A document without an outline offers none.
    await expect.soft(frame.locator('#outlineToggle')).toBeHidden();

    const fetches = { backend: '/be/auth' };
    expectSandboxed(await frameReach(frame, fetches), fetches);
    const own = await frame.evaluate(async () => ({
        cookie: (() => {
            try {
                return `reached: ${document.cookie}`;
            } catch (error) {
                return `refused: ${(error as Error).name}`;
            }
        })(),
        // pdf.js decodes JPEG2000 and JBIG2 images with wasm, in a worker that inherits the
        // frame's CSP: without 'wasm-unsafe-eval' a scanned PDF renders blank.
        workerWasm: await new Promise<string>(resolve => {
            const source = 'WebAssembly.compile(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]))'
                + '.then(() => self.postMessage("compiled"), error => self.postMessage(String(error)));';
            try {
                const worker = new Worker(URL.createObjectURL(new Blob([source], { type: 'text/javascript' })));
                worker.onmessage = event => resolve(event.data);
                // A worker that never starts must fail this reading, not hang the others.
                worker.onerror = event => resolve(`worker failed: ${event.message}`);
            } catch (error) {
                resolve(`worker refused: ${error}`);
            }
        }),
    }));
    expect.soft(own.cookie).toBe('refused: SecurityError');
    expect.soft(own.workerWasm).toBe('compiled');
});

test('a password-protected PDF asks for its password in the frame, and opens with it', async ({ page }) => {
    const frame = await openPdfFrame(page, 'protected.pdf');
    const prompt = frame.locator('#passwordPrompt');
    await expect(prompt).toHaveText('This PDF is protected. Enter its password:', { timeout: 20_000 });

    // Enter, once wrong, then the button.
    await frame.locator('#password').fill('wrong');
    await frame.locator('#password').press('Enter');
    await expect(prompt).toHaveText('That password is not correct. Try again:');
    await frame.locator('#password').fill('secret');
    await frame.getByRole('button', { name: 'Open' }).click();
    await expect(frame.locator('.textLayer')).toContainText('Opened with the password', { timeout: 20_000 });
});

test('the toolbar moves by page number, rotates, and follows the outline', async ({ page }) => {
    const frame = await openPdfFrame(page, 'book.pdf');
    await expect(frame.locator('#pageCount')).toHaveText('/ 3', { timeout: 20_000 });
    const numberBox = frame.locator('#pageNumber');
    await expect(numberBox).toHaveValue('1');

    // A typed page number moves there; one past the end goes to the last page.
    await numberBox.fill('2');
    await numberBox.press('Enter');
    await expect.soft(numberBox).toHaveValue('2');
    await numberBox.fill('99');
    await numberBox.press('Enter');
    await expect.soft(numberBox).toHaveValue('3');

    // Rotation turns every page a quarter: a portrait page lies on its side.
    const firstPage = frame.locator('.page[data-page-number="1"]');
    const portrait = (await firstPage.boundingBox())!;
    await frame.locator('#rotate').click();
    await expect.poll(async () => {
        const box = (await firstPage.boundingBox())!;
        return box.width > box.height;
    }, { message: 'the page is wider than tall' }).toBe(true);
    expect.soft(portrait.height).toBeGreaterThan(portrait.width);

    // The outline opens beside the pages, and an entry moves to its page.
    await frame.locator('#outlineToggle').click();
    const outline = frame.locator('#outline');
    await expect(outline).toBeVisible();
    await expect.soft(outline.getByRole('button')).toHaveText(['One', 'Two', 'Three']);
    await outline.getByRole('button', { name: 'One' }).click();
    await expect.soft(numberBox).toHaveValue('1');
    await frame.locator('#outlineToggle').click();
    await expect.soft(outline).toBeHidden();
});

// A number being typed outlives the pages moving under it: relabelling the box made the browser
// see it as unedited, so Enter fired no change and the move was lost (flaky in CI as "1").
test('a page number being typed survives the pages moving before Enter', async ({ page }) => {
    const frame = await openPdfFrame(page, 'book.pdf');
    await expect(frame.locator('#pageCount')).toHaveText('/ 3', { timeout: 20_000 });
    const numberBox = frame.locator('#pageNumber');
    await numberBox.fill('2');
    await frame.evaluate(async () => {
        const pages = document.getElementById('viewerContainer')!;
        const nextFrames = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        pages.scrollTop = pages.scrollHeight;
        await nextFrames();
        pages.scrollTop = 0;
        await nextFrames();
    });
    await numberBox.press('Enter');
    await expect(numberBox).toHaveValue('2');
    // The compact bar's pill follows the page itself, whatever the box shows.
    await expect.soft(frame.locator('#pagePill')).toHaveText('2 / 3');
    // Leaving the box shows the page the reader is on.
    await frame.locator('#viewerContainer').evaluate(pages => { pages.scrollTop = 0; });
    await numberBox.blur();
    await expect(numberBox).toHaveValue('1');
});

// The window took the focus once its opening animation ended, out of a page number being typed: the box
// submitted what it held so far, and the next key went to a button. The animation is held here until
// the typing is done, as a slow machine now and then did in CI.
test('typing in the document while the window is still opening keeps the focus', async ({ page }) => {
    await page.addStyleTag({ content: '.p-dialog { animation-duration: 60s !important; }' });
    const frame = await openPdfFrame(page, 'book.pdf');
    await expect(frame.locator('#pageCount')).toHaveText('/ 3', { timeout: 20_000 });
    const numberBox = frame.locator('#pageNumber');
    await numberBox.fill('2');

    const stillOpening = await page.evaluate(async () => {
        const opening = document.querySelector('.p-dialog')!.getAnimations();
        const running = opening.some(animation => animation.playState === 'running');
        opening.forEach(animation => animation.finish());
        return running;
    });

    expect(stillOpening, 'typed before the window finished opening').toBe(true);
    await expect(page.locator('.p-dialog')).not.toHaveClass(/p-dialog-enter-active/);
    // PrimeNG focuses some 150 ms after the end.
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 400)));
    await expect(numberBox).toBeFocused();
    // The page's own key, not the box's, which would focus the box again.
    await page.keyboard.press('Enter');
    await expect(frame.locator('#pagePill')).toHaveText('2 / 3');
});

// A key pressed in the frame never reaches the window by itself, so Escape did nothing in a PDF.
test('Escape in the document clears its search first, then closes the window', async ({ page }) => {
    const frame = await openPdfFrame(page, 'book.pdf');
    await expect(frame.locator('#pageCount')).toHaveText('/ 3', { timeout: 20_000 });

    const find = frame.locator('#find');
    await find.fill('starts here');
    await find.press('Escape');
    await expect(find).toHaveValue('');
    await expect(page.getByTestId('viewer-shell')).toBeVisible();

    await find.press('Escape');
    await expect(page.getByTestId('viewer-shell')).toBeHidden();
});

test('full screen is the app\'s button, outside the frame', async ({ page }) => {
    const frame = await openPdfFrame(page, 'report.pdf');
    await expect(frame.locator('.textLayer')).toContainText(TEXT, { timeout: 20_000 });

    const button = page.getByTestId('pdf-viewer-fullscreen');
    await button.click();
    await expect.poll(() => page.evaluate(() => document.fullscreenElement?.querySelector('iframe')?.title))
        .toBe('PDF');
    await expect.soft(button).toHaveAttribute('aria-label', 'Exit full screen');

    // The frame itself may not: the request is refused for want of the permission.
    const fromFrame = await frame.evaluate(() => document.documentElement.requestFullscreen()
        .then(() => 'allowed', (error: Error) => `refused: ${error.name}`));
    expect.soft(fromFrame).toMatch(/^refused/);

    await button.click();
    await expect.poll(() => page.evaluate(() => document.fullscreenElement)).toBeNull();
});

/** Opened at desktop width (the explorer's own phone layout is not what is tested here), then narrowed. */
async function openOnPhone(page: Page, name: string): Promise<Frame> {
    const frame = await openPdfFrame(page, name);
    await page.setViewportSize({ width: 390, height: 844 });
    return frame;
}

test.describe('on a phone', () => {
    test('a bottom bar and sheets instead of the toolbar, and a reading mode', async ({ page }) => {
        const frame = await openOnPhone(page, 'book.pdf');
        const pill = frame.locator('#pagePill');
        await expect(pill).toHaveText('1 / 3', { timeout: 20_000 });
        await expect.soft(frame.locator('.toolbar')).toBeHidden();
        await expect.soft(frame.locator('#bottomBar')).toBeVisible();

        // Contents, as a sheet: an entry moves to its page and closes the sheet.
        await frame.getByRole('button', { name: 'Contents' }).click();
        await expect(frame.getByRole('dialog', { name: 'Contents' })).toBeVisible();
        await frame.locator('#sheetContents').getByRole('button', { name: 'Three' }).click();
        await expect.soft(frame.getByRole('dialog')).toBeHidden();
        await expect.soft(pill).toHaveText('3 / 3');

        // A jump is not reading: the bar is still there.
        await expect.soft(frame.locator('body')).not.toHaveClass(/reading/);

        // Go to page, from the bar.
        await frame.locator('#bottomBar').getByRole('button', { name: 'Go to page' }).click();
        await frame.locator('#gotoPage').fill('1');
        await frame.getByRole('button', { name: 'Go', exact: true }).click();
        await expect.soft(pill).toHaveText('1 / 3');

        // Find is a mode of its own, with a count and next.
        await frame.getByRole('button', { name: 'Find' }).click();
        await frame.locator('#findCompact').fill('starts here');
        // pdf.js counts from where the reader is, so the first match shown depends on the jumps above.
        const findCount = frame.locator('#findCount');
        await expect.soft(findCount).toHaveText(/^[123] of 3$/);
        const first = await findCount.textContent();
        await frame.getByRole('button', { name: 'Next match' }).click();
        await expect.soft(findCount).not.toHaveText(first!);
        await expect.soft(findCount).toHaveText(/^[123] of 3$/);
        await frame.getByRole('button', { name: 'Close search' }).click();
        await expect.soft(frame.locator('#searchBar')).toBeHidden();

        // Reading on hides the bars and the window's header, without re-fitting the pages (the
        // arrows beside them keep their room), and the window shows its own Close; a tap brings
        // the bars back.
        await expect.soft(page.getByTestId('pdf-viewer-fullscreen'), 'no full screen this narrow').toBeHidden();
        const pageWidth = async () => (await frame.locator('.page[data-page-number="1"]').boundingBox())!.width;
        const fitted = await pageWidth();
        const box = (await page.getByTestId('pdf-viewer-frame').boundingBox())!;
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.wheel(0, 300);
        await expect(frame.locator('body')).toHaveClass(/reading/);
        await expect.soft(page.locator('.viewer-header')).toBeHidden();
        await expect.soft(page.getByTestId('viewer-immersive-close')).toBeVisible();
        expect.soft(await pageWidth(), 'the same size as before').toBeCloseTo(fitted, 0);
        await frame.locator('#viewerContainer').click({ position: { x: 200, y: 300 } });
        await expect(frame.locator('body')).not.toHaveClass(/reading/);
        await expect.soft(page.locator('.viewer-header')).toBeVisible();
        await expect.soft(page.getByTestId('viewer-immersive-close')).toBeHidden();

        // The way out stays the window's: reading again, its Close closes the viewer.
        await page.mouse.wheel(0, 300);
        await page.getByTestId('viewer-immersive-close').click();
        await expect(page.getByTestId('viewer-shell')).toBeHidden();
    });

    test('Escape closes an open sheet, and only then the window', async ({ page }) => {
        const frame = await openOnPhone(page, 'book.pdf');
        await expect(frame.locator('#pagePill')).toHaveText('1 / 3', { timeout: 20_000 });

        await frame.getByRole('button', { name: 'Contents' }).click();
        await expect(frame.getByRole('dialog', { name: 'Contents' })).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(frame.getByRole('dialog')).toBeHidden();
        await expect(page.getByTestId('viewer-shell')).toBeVisible();

        await page.keyboard.press('Escape');
        await expect(page.getByTestId('viewer-shell')).toBeHidden();
    });

    test('double-tap, a pinch and a trackpad pinch zoom the pages', async ({ page }) => {
        const frame = await openOnPhone(page, 'book.pdf');
        await expect(frame.locator('#pagePill')).toHaveText('1 / 3', { timeout: 20_000 });
        const width = async () => (await frame.locator('.page[data-page-number="1"]').boundingBox())!.width;
        const fitted = await width();

        await frame.locator('.page[data-page-number="1"]').dblclick();
        await expect.poll(width, { message: 'twice the size' }).toBeGreaterThan(fitted * 1.8);
        await frame.locator('.page[data-page-number="1"]').dblclick();
        await expect.poll(width, { message: 'back to the width' }).toBeLessThan(fitted * 1.05);

        // Two fingers moving apart, through pdf.js's TouchManager. Dispatched in the frame: touches
        // sent through the DevTools protocol carry no screen coordinates, which is what pdf.js
        // measures a pinch by, and a phone's do.
        await frame.evaluate(async () => {
            const container = document.getElementById('viewerContainer')!;
            const box = container.getBoundingClientRect();
            const cx = box.left + box.width / 2;
            const cy = box.top + box.height / 2;
            const fire = (type: string, gap: number | null) => {
                const touches = gap === null ? [] : [1, 2].map(id => {
                    const x = cx + (id === 1 ? -gap : gap);
                    return new Touch({ identifier: id, target: container, clientX: x, clientY: cy, screenX: x, screenY: cy });
                });
                container.dispatchEvent(new TouchEvent(type, {
                    touches, targetTouches: touches, changedTouches: touches, cancelable: true, bubbles: true,
                }));
            };
            fire('touchstart', 30);
            for (let gap = 40; gap <= 150; gap += 10) {
                fire('touchmove', gap);
                await new Promise(resolve => setTimeout(resolve, 16));
            }
            fire('touchend', null);
        });
        await expect.poll(width, { message: 'pinched apart, larger' }).toBeGreaterThan(fitted * 1.5);
        await frame.locator('.page[data-page-number="1"]').dblclick();
        await expect.poll(width, { message: 'back to the width' }).toBeLessThan(fitted * 1.05);

        // A trackpad pinch arrives as a wheel with Ctrl held.
        const box = (await page.getByTestId('pdf-viewer-frame').boundingBox())!;
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.keyboard.down('Control');
        await page.mouse.wheel(0, -240);
        await page.keyboard.up('Control');
        await expect.poll(width, { message: 'pinched larger' }).toBeGreaterThan(fitted * 1.2);
    });
});
