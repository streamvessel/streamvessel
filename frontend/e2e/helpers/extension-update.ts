import { BrowserContext, Page } from '@playwright/test';
import { setExtensionStorage } from './extension-storage';

export interface UpdatePayload {
    version: string;
    detectedAt?: number;
}

/**
 * Write the `extensionUpdate` entry to chrome.storage.local. Pass null to clear.
 * Call from a page already on the extension origin.
 */
export async function setStoredUpdate(page: Page, payload: UpdatePayload | null): Promise<void> {
    await page.evaluate(async (p) => {
        if (p === null) {
            await chrome.storage.local.remove('extensionUpdate');
            return;
        }
        await chrome.storage.local.set({
            extensionUpdate: {
                available: true,
                version: p.version,
                detectedAt: p.detectedAt ?? Date.now()
            }
        });
    }, payload);
}

/**
 * Write the `extensionUpdate` entry to chrome.storage.local via the extension's
 * service worker, BEFORE creating the page that boots Angular. Uses the SW
 * (not a throwaway page) so we never boot ExtensionUpdateService in a seed
 * context — which would otherwise fire its own `extension_update_available`
 * analytics event when the storage write trips its storage.onChanged listener,
 * racing the seed-page close and intermittently leaking a duplicate event
 * into a spec that counts them (e2e/cloud/).
 *
 */
export async function seedStorageBeforeBoot(
    context: BrowserContext,
    payload: UpdatePayload
): Promise<void> {
    await setExtensionStorage(context, {
        extensionUpdate: {
            available: true,
            version: payload.version,
            detectedAt: payload.detectedAt ?? Date.now(),
        }
    });
}

/**
 * Replace chrome.runtime.reload with a no-op counter exposed at window.__reloadCalls.
 * Page-scoped, not context-scoped: the persistent context is worker-scoped and
 * Playwright exposes no removeInitScript, so a context init script would apply to
 * every page for the rest of the run. Call after newPage() and before goto().
 */
export async function installReloadMock(page: Page): Promise<void> {
    await page.addInitScript(() => {
        (window as any).__reloadCalls = 0;
        if (typeof chrome !== 'undefined' && chrome.runtime) {
            chrome.runtime.reload = () => { (window as any).__reloadCalls++; };
        }
    });
}

export async function getReloadCallCount(page: Page): Promise<number> {
    return page.evaluate(() => (window as any).__reloadCalls ?? 0);
}

// ---- Reopen flag (set by Angular before reload; read by the SW after install) ----

export interface ReopenPayload {
    url: string;
    requestedAt: number;
}

export async function setReopenFlag(page: Page, payload: ReopenPayload | null): Promise<void> {
    await page.evaluate(async (p) => {
        if (p === null) {
            await chrome.storage.local.remove('reopenAfterUpdate');
            return;
        }
        await chrome.storage.local.set({ reopenAfterUpdate: p });
    }, payload);
}

export async function getReopenFlag(page: Page): Promise<ReopenPayload | null> {
    return page.evaluate(async () => {
        const items = await chrome.storage.local.get('reopenAfterUpdate');
        const v = items['reopenAfterUpdate'];
        return v && typeof v.url === 'string' && typeof v.requestedAt === 'number'
            ? { url: v.url, requestedAt: v.requestedAt }
            : null;
    });
}

// ---- Toast flag (written by the SW; read by Angular on the reopened tab) ----

export interface ToastPayload {
    version: string;
    writtenAt: number;
}

export async function getToastFlag(page: Page): Promise<ToastPayload | null> {
    return page.evaluate(async () => {
        const items = await chrome.storage.local.get('updateAppliedToast');
        const v = items['updateAppliedToast'];
        return v && typeof v.version === 'string' && typeof v.writtenAt === 'number'
            ? { version: v.version, writtenAt: v.writtenAt }
            : null;
    });
}

/**
 * Write the `updateAppliedToast` flag via the extension's service worker,
 * BEFORE creating the page that boots Angular. Same reasoning as
 * `seedStorageBeforeBoot`: avoid booting Angular in a seed context where
 * the post-update toast consumer would fire a `extension_update_reopened`
 * analytics event during the seed-and-close window.
 */
export async function seedToastFlagBeforeBoot(
    context: BrowserContext,
    payload: { version: string; writtenAt?: number }
): Promise<void> {
    await setExtensionStorage(context, {
        updateAppliedToast: {
            version: payload.version,
            writtenAt: payload.writtenAt ?? Date.now(),
        }
    });
}
