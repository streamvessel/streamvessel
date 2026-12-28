import { type Page, expect } from '@playwright/test';

// Actively dismiss any open PrimeNG toasts, and keep dismissing until the screen stays clear.
//
// One sweep is not enough, because a toast can arrive AFTER it: the save-time bucket-exposure
// check fires its warning only once its probe has answered, which is a beat later than the
// connection row appearing — and every MiniStack bucket is anonymously readable, so every
// connection these specs create raises one. A single sweep plus a wait raced that toast and lost:
// `showWarn` lives 4s and the wait gave up at 3s, so the toast was still standing at the deadline.
//
// So: click every close button once per poll turn (in-page, to avoid Playwright actionability
// retries racing the toast's own exit animation), and require the count to read zero on several
// consecutive turns before calling it clear. A toast that lands mid-sweep is closed on the next
// turn rather than outliving the assertion.
const CLEAR_READINGS_REQUIRED = 3;
const POLL_INTERVAL_MS = 200;

export async function dismissToasts(page: Page): Promise<void> {
    let clearReadings = 0;
    await expect
        .poll(
            async () => {
                const open = await page.evaluate(() => {
                    document
                        .querySelectorAll<HTMLElement>('.p-toast .p-toast-close-button')
                        .forEach(el => el.click());
                    return document.querySelectorAll('.p-toast-message').length;
                });
                clearReadings = open === 0 ? clearReadings + 1 : 0;
                return clearReadings;
            },
            { timeout: 12_000, intervals: [POLL_INTERVAL_MS] },
        )
        .toBeGreaterThanOrEqual(CLEAR_READINGS_REQUIRED);
}
