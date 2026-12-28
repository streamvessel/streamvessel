// An extension update, by Chrome in the background or from "Update now", for the app to report
// as extension_updated on its next start (forwardPendingExtensionUpdated in app.module.ts reads
// and clears the flag).

export const UPDATED_PENDING_KEY = 'extension_updated_pending';

/**
 * Two updates before that start report as one, from the first version to the last.
 * Back at the first version (a rollback), nothing changed: the flag goes.
 */
export async function recordExtensionUpdated(previousVersion) {
    try {
        const to = chrome.runtime.getManifest().version;
        const items = await chrome.storage.local.get(UPDATED_PENDING_KEY);
        const from = items[UPDATED_PENDING_KEY]?.from ?? previousVersion;
        if (!from) return;
        if (from === to) {
            await chrome.storage.local.remove(UPDATED_PENDING_KEY);
            return;
        }
        await chrome.storage.local.set({ [UPDATED_PENDING_KEY]: { from, to } });
    } catch (e) {
        console.warn('Failed to write update pending flag:', e);
    }
}
