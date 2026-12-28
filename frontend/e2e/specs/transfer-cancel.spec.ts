import { test, expect } from '../fixtures/extension';
import { clearBucket, seedBucket } from '../helpers/s3';
import { sel } from '../helpers/selectors';
import { openRowMenu } from '../helpers/explorer';
import { MINISTACK_PORT } from '../env';
import { type Page } from '@playwright/test';

// Mirrors SMALL_OBJECT_COPY_CONCURRENCY in file-copy-move.service.ts: the seeded objects are small.
const SMALL_OBJECT_COPY_CONCURRENCY = 6;

/**
 * Holds every server-side copy open until release() is called, so the panel stays
 * mid-transfer for as long as the test needs, and records the ones that were issued.
 *
 * Routed on the page, not the context: the fixture's context is worker-scoped and a
 * route on it would leak into neighbouring specs.
 */
async function stallCopies(page: Page): Promise<{ release: () => void; copied: string[] }> {
    const copied: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await page.route(new RegExp(`:${MINISTACK_PORT}/`), async route => {
        const request = route.request();
        if (request.headers()['x-amz-copy-source']) {
            copied.push(new URL(request.url()).pathname);
            await gate;
        }
        await route.continue().catch(() => { /* aborted with the cancelled transfer */ });
    });
    return { release, copied };
}

test.describe('Stop-transferring confirmation (extension mode, MiniStack backend)', () => {
    test.beforeEach(async ({ s3 }) => {
        await clearBucket(s3);
    });

    test('the close button asks before stopping, and only stops once confirmed', async ({ extensionPage, openSeeded, s3 }) => {
        // Two more than run at once, so some are still queued when the copy is stopped.
        await seedBucket(s3, [
            ...Array.from({ length: SMALL_OBJECT_COPY_CONCURRENCY + 2 }, (_, i) => `src/${i}.txt`),
            'dest/.placeholder',
        ]);
        await openSeeded();
        const { release, copied } = await stallCopies(extensionPage);

        try {
            await openRowMenu(extensionPage, 'src', 'Copy');
            await openRowMenu(extensionPage, 'dest', 'Paste');

            await expect(extensionPage.locator(sel.transferProgressStrip))
                .toBeVisible({ timeout: 15_000 });

            // Positive control: the route matched and the cap's worth of copies really
            // are being held. Asserted at full strength, not > 0, so a short intercept
            // fails here with a readable count rather than at the closing assertion.
            await expect.poll(() => copied.length, { timeout: 15_000 })
                .toBe(SMALL_OBJECT_COPY_CONCURRENCY);

            await expect(extensionPage.locator(sel.transferProgressClose))
                .toHaveText(/Stop copying/);

            // Declining leaves the panel and the transfer alone.
            await extensionPage.locator(sel.transferProgressClose).click();
            await expect(extensionPage.locator(sel.confirmDialog)).toBeVisible();
            await extensionPage.locator(sel.confirmDialogReject).click();
            await expect(extensionPage.locator(sel.confirmDialog)).toBeHidden();
            await expect(extensionPage.locator(sel.transferProgressStrip)).toBeVisible();

            // Accepting stops and closes. Gate on visibility before clicking accept:
            // a lingering exit-animating dialog double-matches under strict mode, and
            // that race reproduces on CI even though local runs never show it.
            await extensionPage.locator(sel.transferProgressClose).click();
            await expect(extensionPage.locator(sel.confirmDialog)).toBeVisible();
            await extensionPage.locator(sel.confirmDialogAccept).click();
            await expect(extensionPage.locator(sel.transferProgressStrip)).toBeHidden();
        } finally {
            release();
        }

        // Had the queue survived the cancel, mergeMap would dequeue the last two objects the
        // moment the released copies settle -- milliseconds against local MiniStack.
        // Not pollable: proving they were never issued is proving an absence.
        // eslint-disable-next-line playwright/no-wait-for-timeout -- bounded wait to prove absence
        await extensionPage.waitForTimeout(1_000);
        expect(copied).toHaveLength(SMALL_OBJECT_COPY_CONCURRENCY);
    });
});
