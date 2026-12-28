// The page Chrome opens when the extension is removed is told only the version and a coarse install
// age, never the client id. build-config.js decides whether there is one, and where.

import { UNINSTALL_FEEDBACK } from './build-config.js';

export const INSTALL_AT_KEY = 'extension_install_at';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Coarse on purpose: the page never learns the install date. */
export function daysSinceInstallBucket(installAt, now) {
    const days = Math.floor((now - installAt) / DAY_MS);
    if (days < 1) return '0';
    if (days < 2) return '1';
    if (days < 8) return '2-7';
    if (days < 31) return '8-30';
    return '31+';
}

/** An empty string clears the URL, so a build with the page off opens nothing. */
export function uninstallUrl({ feedback, version, installAt, now }) {
    if (!feedback.enabled || !feedback.url) return '';
    const url = new URL(feedback.url);
    url.searchParams.set('version', version);
    if (typeof installAt === 'number') {
        url.searchParams.set('days_since_install', daysSinceInstallBucket(installAt, now));
    }
    return url.toString();
}

/** Chrome keeps the last URL set, so the age in it goes stale unless this runs again. */
export async function refreshUninstallUrl(feedback = UNINSTALL_FEEDBACK) {
    try {
        const items = await chrome.storage.local.get(INSTALL_AT_KEY);
        const url = uninstallUrl({
            feedback,
            version: chrome.runtime.getManifest().version,
            installAt: items[INSTALL_AT_KEY],
            now: Date.now()
        });
        chrome.runtime.setUninstallURL(url, () => {
            if (chrome.runtime.lastError) {
                console.warn('setUninstallURL failed:', chrome.runtime.lastError.message);
            }
        });
    } catch (e) {
        console.warn('refreshUninstallUrl failed:', e?.message ?? e);
    }
}

/**
 * Seeds the install time the age counts from. Called on a fresh install only, when storage is
 * empty. An install from before this change has one only if the hosted build's rate prompt seeded
 * it (`cloud.module.ts`); otherwise its URL has no age.
 */
export async function recordInstallAt(now) {
    try {
        await chrome.storage.local.set({ [INSTALL_AT_KEY]: now });
    } catch (e) {
        console.warn('recordInstallAt failed:', e?.message ?? e);
    }
}
