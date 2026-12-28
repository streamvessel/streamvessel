import type { BrowserContext } from '@playwright/test';
import { getServiceWorker } from './service-worker';
import type { S3Connection } from '../../src/app/sv/storage-manager/service/dto/S3Connection';

// Write to chrome.storage.local via the extension's service worker.
export async function setExtensionStorage(
    context: BrowserContext,
    items: Record<string, unknown>,
): Promise<void> {
    const worker = await getServiceWorker(context);
    await worker.evaluate((data) => new Promise<void>(resolve => {
        (globalThis as any).chrome.storage.local.set(data, () => resolve());
    }), items);
}

// Like setExtensionStorage but wipes chrome.storage.local first, so any extra
// keys written by a previous test (e.g., extensionUpdate, extension_install_at)
// don't leak in. Use as the per-test state reset; use setExtensionStorage when
// you intentionally want to merge into existing state.
export async function resetExtensionStorage(
    context: BrowserContext,
    items: Record<string, unknown>,
): Promise<void> {
    const worker = await getServiceWorker(context);
    await worker.evaluate((data) => new Promise<void>(resolve => {
        (globalThis as any).chrome.storage.local.clear(() => {
            (globalThis as any).chrome.storage.local.set(data, () => resolve());
        });
    }), items);
}

// Read the full chrome.storage.local contents via the extension's service
// worker. Counterpart of setExtensionStorage; used to assert on persisted
// state (e.g., that clearConnectionState evicted a connection's keys).
export async function getExtensionStorage(
    context: BrowserContext,
): Promise<Record<string, unknown>> {
    const worker = await getServiceWorker(context);
    return worker.evaluate(() => new Promise<Record<string, unknown>>(resolve => {
        (globalThis as any).chrome.storage.local.get(null, (items: Record<string, unknown>) => resolve(items));
    }));
}

// Look up a connection's real id by display name. Not off the URL:
// ExplorerShellComponent strips the :connectionId segment once it has consumed it.
export async function getConnectionIdByName(context: BrowserContext, name: string): Promise<string> {
    const all = await getExtensionStorage(context);
    const record = Object.keys(all)
        .filter(key => key.startsWith('S3C_'))
        .map(key => all[key] as S3Connection)
        .find(connection => connection.connectionName === name);
    if (!record?.connectionId) {
        throw new Error(`No connection named "${name}" found in chrome.storage.local`);
    }
    return record.connectionId;
}
