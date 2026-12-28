import { test, expect } from '../fixtures/extension';
import { sel, rowByName, explorerRowByPath } from '../helpers/selectors';
import {
    expandFolder,
    reloadAtBareExplorerRoute,
    saveAndOpenConnection,
} from '../helpers/explorer';
import { getExtensionStorage, setExtensionStorage } from '../helpers/extension-storage';
import { resetBucketWith } from '../helpers/s3';
import { MINISTACK_DEFAULT_BUCKET } from '../fixtures/ministack';

// End-to-end proof that S3StateService round-trips through the REAL
// ExtensionKeyValueStorage / chrome.storage.local wiring. The
// unit suite runs against an in-memory fake, so a key-namespace or
// hydration-timing bug in prod wiring would pass every unit test.
test.describe('Explorer state persistence (chrome.storage round-trip)', () => {
    test.beforeEach(async ({ s3 }) => {
        await resetBucketWith(s3, ['folder-a/nested.txt', 'root.txt']);
    });

    test('connection, bucket and expanded folder re-hydrate after a full reload', async ({ extensionPage, extensionId, openSeeded }) => {
        // Seeded: this asserts the route-param branch of the pointer write
        // (bucket-selector.component.ts:65), which is the branch every seeded
        // spec depends on. The open-from-list branch (:99) is covered by test 2.
        await openSeeded({ connectionName: 'state-persist' });
        await expandFolder(extensionPage, 'folder-a');
        await expect(extensionPage.locator(explorerRowByPath('folder-a/nested.txt'))).toBeVisible();

        // Full document load at the bare route: connection must come back via
        // the persisted pointer, not the route param.
        await reloadAtBareExplorerRoute(extensionPage, extensionId);

        // Connection dropdown first, bucket dropdown second (bucket-selector template order).
        const dropdowns = extensionPage.locator('.bucket-selector-dropdown');
        await expect(dropdowns.nth(0)).toContainText('state-persist');
        await expect(dropdowns.nth(1)).toContainText(MINISTACK_DEFAULT_BUCKET);

        // Expanded-path replay: the nested row is visible without any click.
        await expect(extensionPage.locator(explorerRowByPath('folder-a/nested.txt'))).toBeVisible();
    });

    test('deleting a connection evicts its persisted state end-to-end', async ({ extensionPage, extensionId, context }) => {
        const connectionId = await saveAndOpenConnection(extensionPage, 'state-evict');
        await expandFolder(extensionPage, 'folder-a');
        await expect(extensionPage.locator(explorerRowByPath('folder-a/nested.txt'))).toBeVisible();

        // A real crypto.randomUUID() from CredentialsStorageService — asserting the
        // shape catches a broken lookup here instead of a confusing poll timeout below.
        expect(connectionId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

        // scan_always_<id> is only written by the bucket-search "always
        // continue" flow, never by open+expand. Seed it so its eviction
        // assertion below has real signal (clearConnectionState removes it
        // unconditionally by exact key name).
        await setExtensionStorage(context, { [`scan_always_${connectionId}`]: true });

        // Back to the connections list (hash nav is enough here — no
        // re-hydration needed for a delete) and delete the connection.
        await extensionPage.goto(`chrome-extension://${extensionId}/index.html#/s3-connections`);
        await extensionPage.locator(`${rowByName('state-evict')} ${sel.connectionRowDelete}`).click();
        await extensionPage.locator(sel.confirmDialogAccept).click();
        await expect(extensionPage.locator(rowByName('state-evict'))).toHaveCount(0);

        // clearConnectionState is fire-and-forget from deleteConnection (the
        // row disappears before eviction completes) — poll until every key
        // family for this connection is gone from REAL chrome.storage.local.
        await expect.poll(async () => {
            const all = await getExtensionStorage(context);
            return Object.keys(all).filter(key =>
                key === 'connection'
                || key === `bucket_${connectionId}`
                || key.startsWith(`es2_:${connectionId}:`)
                || key.startsWith(`es_:${connectionId}:`)
                || key === `scan_always_${connectionId}`
                || key.startsWith(`s3_region_${connectionId}:`),
            );
        }).toEqual([]);

        // On a fresh boot at the bare route, nothing auto-selects. (Weak on its own — the
        // bucket-selector ignores dangling pointers — hence the storage assertion above.)
        await reloadAtBareExplorerRoute(extensionPage, extensionId);
        await expect(extensionPage.locator('.bucket-selector-dropdown').first()).toContainText('Select connection');
        // The toolbar group (search/upload/share) is gated on a selected bucket.
        await expect(extensionPage.locator(sel.searchButton)).toHaveCount(0);
    });
});
