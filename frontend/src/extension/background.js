// Chrome Extension Background Script

import { recordInstallAt, refreshUninstallUrl } from './uninstall-url.js';
import { recordExtensionUpdated } from './update-flag.js';

const UPDATE_ALARM_NAME = 'sv-update-check';
const UPDATE_STORAGE_KEY = 'extensionUpdate';
const WELCOME_URL = 'index.html#/welcome';
const REOPEN_STORAGE_KEY = 'reopenAfterUpdate';
const TOAST_STORAGE_KEY = 'updateAppliedToast';
const REOPEN_TTL_MS = 60_000;

function scheduleUpdateChecks() {
    chrome.alarms.get(UPDATE_ALARM_NAME, (existing) => {
        if (existing) return;
        chrome.alarms.create(UPDATE_ALARM_NAME, {
            delayInMinutes: 1,
            periodInMinutes: 360
        });
    });
}

function runUpdateCheck() {
    try {
        // Use the callback form (Chrome 25+) rather than the Promise form
        // (Chrome 109+) so this works on the full MV3 floor (Chrome 88+).
        // Defense in depth: onUpdateAvailable can miss in MV3 (idle SW,
        // CDN propagation lag). When the check itself reports
        // update_available, persist the flag ourselves so the page-side
        // listener picks it up.
        chrome.runtime.requestUpdateCheck((status, details) => {
            if (chrome.runtime.lastError) {
                console.warn('requestUpdateCheck error:', chrome.runtime.lastError.message);
                return;
            }
            if (status === 'update_available' && details?.version) {
                chrome.storage.local.set({
                    [UPDATE_STORAGE_KEY]: {
                        available: true,
                        version: details.version,
                        detectedAt: Date.now()
                    }
                });
            }
        });
    } catch (e) {
        console.warn('requestUpdateCheck threw:', e?.message ?? e);
    }
}

globalThis.reopenAfterUpdateIfPending = async function reopenAfterUpdateIfPending() {
    try {
        const items = await chrome.storage.local.get(REOPEN_STORAGE_KEY);
        const entry = items?.[REOPEN_STORAGE_KEY];
        // Always clear the key — stale or fresh.
        await chrome.storage.local.remove(REOPEN_STORAGE_KEY);
        if (!entry || typeof entry.url !== 'string' || typeof entry.requestedAt !== 'number') return;
        if (Date.now() - entry.requestedAt > REOPEN_TTL_MS) return;
        // Defense: only reopen extension-origin URLs we issued ourselves.
        const expectedPrefix = chrome.runtime.getURL('');
        if (!entry.url.startsWith(expectedPrefix)) return;
        // Hand off "show the success toast" to the freshly-opened tab.
        await chrome.storage.local.set({
            [TOAST_STORAGE_KEY]: {
                version: chrome.runtime.getManifest().version,
                writtenAt: Date.now()
            }
        });
        await chrome.tabs.create({ url: entry.url, active: true });
    } catch (e) {
        console.warn('reopenAfterUpdateIfPending failed:', e);
    }
};

// The e2e suite calls it from the worker, as it does reopenAfterUpdateIfPending.
globalThis.recordExtensionUpdated = recordExtensionUpdated;

// Listen for extension installation or update ('chrome_update' is Chrome's own, not ours)
chrome.runtime.onInstalled.addListener((details) => {
    console.log('Stream Vessel Extension installed or updated', details.reason);
    // Clear any stale update flag — we are now the new version.
    chrome.storage.local.remove(UPDATE_STORAGE_KEY);
    scheduleUpdateChecks();

    if (details.reason === 'install') {
        recordInstallAt(Date.now()).then(() => refreshUninstallUrl());
        const version = chrome.runtime.getManifest().version;
        chrome.storage.local.set({ extension_installed_pending: { version } }, () => {
            if (chrome.runtime.lastError) {
                console.warn('Failed to write install pending flag:', chrome.runtime.lastError.message);
            }
            chrome.tabs.create({ url: chrome.runtime.getURL(WELCOME_URL) }, () => {
                if (chrome.runtime.lastError) {
                    console.error('Failed to open welcome tab:', chrome.runtime.lastError.message);
                }
            });
        });
    }

    if (details.reason === 'update') {
        // Written before a reopened tab can start and look for it.
        recordExtensionUpdated(details.previousVersion).then(globalThis.reopenAfterUpdateIfPending);
    }
});

// Re-arm the alarm on every SW startup (alarms persist, but get() also confirms).
scheduleUpdateChecks();
// The uninstall URL carries the install age, so renew it whenever the worker wakes.
refreshUninstallUrl();

chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === UPDATE_ALARM_NAME) {
        runUpdateCheck();
        // A worker kept awake by other events never restarts, so renew it here too.
        refreshUninstallUrl();
    }
});

chrome.runtime.onUpdateAvailable.addListener((details) => {
    chrome.storage.local.set({
        [UPDATE_STORAGE_KEY]: {
            available: true,
            version: details.version,
            detectedAt: Date.now()
        }
    });
});

// Listen for browser action click (extension icon click)
chrome.action.onClicked.addListener(() => {
    console.log('Extension icon clicked');
    try {
        const indexUrl = chrome.runtime.getURL('index.html');
        console.log('Opening URL:', indexUrl);

        chrome.tabs.create({ url: indexUrl }, (newTab) => {
            if (chrome.runtime.lastError) {
                console.error('Error creating tab:', chrome.runtime.lastError);
            } else {
                console.log('New tab created:', newTab);
            }
        });
    } catch (error) {
        console.error('Exception when creating tab:', error);
    }
});

// Handle unhandled errors in the service worker
self.addEventListener('error', (event) => {
    console.error('Extension error:', event.message);
    event.preventDefault();
});
