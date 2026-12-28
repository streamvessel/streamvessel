import { test, expect } from '../fixtures/extension';
import { sel } from '../helpers/selectors';
import { pickFiles } from '../helpers/upload';
import { MINISTACK_PORT } from '../env';
import { type Page } from '@playwright/test';
import { SMALL_FILE_UPLOAD_CONCURRENCY } from '../../src/app/sv/storage-manager/service/multipart-plan';

/**
 * Holds every S3 PUT open until the returned release() is called, so the panel
 * stays mid-upload for exactly as long as the test needs.
 *
 * Also records the object path of every PUT the page actually issues. Asserting
 * on that, rather than on bucket contents, is what makes cancellation testable:
 * a listing can race ahead of an upload that is still perfectly well running,
 * so "the key isn't there yet" proves nothing.
 *
 * Routed on the page, not the context: the extension fixture's context is
 * worker-scoped and shared across specs, whereas the page is rebuilt per test,
 * so a page route cannot leak into its neighbours.
 */
async function stallUploads(page: Page): Promise<{ release: () => void; putPaths: string[] }> {
    const putPaths: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await page.route(new RegExp(`:${MINISTACK_PORT}/`), async route => {
        const request = route.request();
        if (request.method() === 'PUT') {
            putPaths.push(new URL(request.url()).pathname);
            await gate;
        }
        await route.continue().catch(() => { /* aborted with the cancelled upload */ });
    });
    return { release: () => release(), putPaths };
}

// Toolbar upload: cloud-upload button -> picker dialog -> the hidden file input.
// 1 KB apiece so the stalled PUTs below have something to hold open. The picker
// closes itself on selection; awaiting that keeps the Escape presses in these tests
// unambiguously about the progress panel.
const stallableFiles = (names: string[]) => names.map(name => ({ name, content: 'x'.repeat(1024) }));

// Small files go up SMALL_FILE_UPLOAD_CONCURRENCY at a time on S3, so that many are in flight
// once the panel is up, and only the two after them are still queued.
const IN_FLIGHT = Array.from({ length: SMALL_FILE_UPLOAD_CONCURRENCY },
    (_, i) => i === 0 ? 'cancel-spec-first.txt' : `cancel-spec-inflight-${i}.txt`);
const CANCEL_SPEC_FILES = [...IN_FLIGHT, 'cancel-spec-queued-a.txt', 'cancel-spec-queued-b.txt'];

// Deliberately no clearBucket(): the bucket is shared with every other spec in
// the run, and wiping it mid-flight is what makes neighbouring specs fail for
// reasons they didn't cause. These tests use distinctive file names and assert
// only on those, so they neither disturb nor depend on anything else.
test.describe('Stop-uploading confirmation (extension mode, MiniStack backend)', () => {
    // Covers the wiring unit tests can't reach: PrimeNG honouring closable/
    // closeOnEscape:false, a real Escape reaching the document listener, and the
    // confirm dialog actually rendering (CUSTOM_ELEMENTS_SCHEMA would silently
    // swallow it if its module were ever dropped).
    test('Escape asks before stopping, and only stops once confirmed', async ({ extensionPage, openSeeded }) => {
        await openSeeded();
        const { release, putPaths } = await stallUploads(extensionPage);

        try {
            await pickFiles(extensionPage, stallableFiles(CANCEL_SPEC_FILES), { awaitDialogClose: true });

            // Panel is up and reports work in progress.
            await expect(extensionPage.locator(sel.uploadProgressClose)).toHaveText(/Stop uploading/);

            // Proves the route matched: every later putPaths assertion is negative
            // and would hold just as well on an empty array.
            await expect.poll(() => putPaths.some(p => p.includes('cancel-spec-first'))).toBe(true);
            // Every PUT is held, so this many sent means this many running at once.
            await expect.poll(() => putPaths.filter(p => /cancel-spec-(first|inflight)/.test(p)).length)
                .toBe(SMALL_FILE_UPLOAD_CONCURRENCY);

            // Escape prompts instead of aborting.
            await extensionPage.keyboard.press('Escape');
            await expect(extensionPage.locator(sel.confirmDialog)).toBeVisible();

            // Declining leaves the panel and the queue alone.
            await extensionPage.locator(sel.confirmDialogReject).click();
            await expect(extensionPage.locator(sel.confirmDialog)).toBeHidden();
            await expect(extensionPage.locator(sel.uploadProgressClose)).toBeVisible();

            // Escape again, then confirm: the panel closes and says so.
            await extensionPage.keyboard.press('Escape');
            await expect(extensionPage.locator(sel.confirmDialog)).toBeVisible();
            await extensionPage.locator(sel.confirmDialogAccept).click();

            await expect(extensionPage.locator(sel.uploadProgressClose)).toHaveCount(0);
            await expect(
                extensionPage.locator('.p-toast-message-text', { hasText: 'Upload stopped' }),
            ).toBeVisible({ timeout: 10_000 });
        } finally {
            release();
        }

        // Had the queue not been cancelled, the lane would pull the next file the
        // moment a released PUT settles — tens of milliseconds against local MiniStack.
        // 1s is a ~30x margin on that; the old 3s was ~100x for no extra confidence.
        // Not pollable: the confirmed cancel aborts the released PUT too, so the bucket
        // never gains a key to wait for.
        // eslint-disable-next-line playwright/no-wait-for-timeout -- bounded wait to prove absence
        await extensionPage.waitForTimeout(1_000);
        expect(putPaths.filter(path => path.includes('queued'))).toEqual([]);
    });

});
