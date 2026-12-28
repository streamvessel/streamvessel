import type { BrowserContext, Page, Worker } from '@playwright/test';

/**
 * Open a new page on the extension origin. `hash` selects a route, e.g. '#/welcome'.
 *
 * Not for the two update-nudge tests that install a reload mock: those must run their
 * own page.addInitScript between newPage() and goto(), which this cannot express.
 */
export async function openExtensionPage(
    context: BrowserContext,
    extensionId: string,
    hash = '',
): Promise<Page> {
    const page = await context.newPage();
    await clearSavedRequestPath(page);
    await page.goto(`chrome-extension://${extensionId}/index.html${hash}`);
    return page;
}

// localStorage survives the chrome.storage reset, so a sign-in that never completed
// leaves a return path — and the prompt it started from — behind for the next test.
// An init script, not a post-goto page.evaluate(): a hash of '#/login' or
// '#/login/verify' boots LoginComponent/LoginVerifyComponent on this same goto, and
// either reads the saved login source in its constructor/ngOnInit before a
// post-goto evaluate would ever run.
async function clearSavedRequestPath(page: Page): Promise<void> {
    await page.addInitScript(() => {
        localStorage.removeItem('savedRequestPath');
        localStorage.removeItem('savedLoginSource');
    });
}

// Resolve the extension's service worker, waiting for registration if needed.
// All chrome.storage access from outside an extension page goes through it.
export async function getServiceWorker(context: BrowserContext): Promise<Worker> {
    const [worker] = context.serviceWorkers();
    if (worker) return worker;
    return context.waitForEvent('serviceworker');
}

// The extension's runtime ID, derived from its service-worker URL host.
export async function getExtensionId(context: BrowserContext): Promise<string> {
    const worker = await getServiceWorker(context);
    return new URL(worker.url()).host;
}

// Close every page except the persistent context's initial blank page.
export async function closeExtraPages(context: BrowserContext): Promise<void> {
    const pages = context.pages();
    for (const p of pages.slice(1)) await p.close().catch(() => {});
}
