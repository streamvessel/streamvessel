import { test, expect } from '../fixtures/extension';
import { DESKTOP_VIEWPORT } from '../fixtures/constants';
import { openExplorerView, pickStorage } from '../helpers/explorer';
import { clearBucket, listKeys, seedBucket } from '../helpers/s3';
import { sel } from '../helpers/selectors';
import { dragRowToRow, mouseDrag } from '../helpers/dnd';
import { setExtensionStorage } from '../helpers/extension-storage';
import { makeConnectionSeed } from '../helpers/connection-seed';
import { MINISTACK_DEFAULT_BUCKET, MINISTACK_SECOND_BUCKET } from '../fixtures/ministack';

// Extension mode only: the chromium-web mocked backend has no route for copy/move.
const PANE = 'app-explorer-pane';
const ADD_PANE = '[data-testid="add-pane"]';

// Both records carry an explicit bucketPath so each pane opens straight into its own
// bucket: the selector otherwise auto-picks buckets[0] for both, addressing one
// storage twice and making the cross-connection case prove nothing.
const SOURCE_OVERRIDES = { connectionName: 'source-conn', bucketPath: MINISTACK_DEFAULT_BUCKET };
const DESTINATION = makeConnectionSeed({
    connectionId: '5eeded00-0000-4000-8000-000000000002',
    connectionName: 'destination-conn',
    bucketPath: MINISTACK_SECOND_BUCKET,
});

test.describe('Dragging between panes (extension mode, MiniStack backend)', () => {
    test.beforeEach(async ({ s3 }) => {
        await clearBucket(s3);
    });

    // The second bucket is run-global; objects left in it would outlive this file.
    test.afterAll(async ({ s3 }) => {
        await clearBucket(s3, MINISTACK_SECOND_BUCKET);
    });

    test('a drag lands in the folder the OTHER pane is showing', async ({ extensionPage, openSeeded, s3 }) => {
        // Two folders named beta, one nested in alpha: a document-wide selector
        // cannot tell the two panes' rows apart, which is the bug being fixed.
        await seedBucket(s3, ['moveme.txt', 'beta/.keep', 'alpha/beta/.keep']);
        await openSeeded();
        await openExplorerView(extensionPage);
        await extensionPage.setViewportSize(DESKTOP_VIEWPORT);

        const panes = extensionPage.locator(PANE);
        await extensionPage.locator(ADD_PANE).click();
        await expect(panes).toHaveCount(2);

        await panes.nth(1).locator(sel.feRowName('alpha')).dblclick();
        await expect(panes.nth(1).locator(sel.feRow('beta'))).toBeVisible();
        await expect(panes.nth(0).locator(sel.feRow('beta'))).toBeVisible();

        await dragRowToRow(
            extensionPage,
            panes.nth(0).locator(sel.feRow('moveme.txt')),
            panes.nth(1).locator(sel.feRow('beta')),
        );

        await expect.poll(() => listKeys(s3), { timeout: 15_000 })
            .toEqual(['alpha/beta/.keep', 'alpha/beta/moveme.txt', 'beta/.keep']);
    });

    // A real mouse drag: PrimeNG's tree node can cancel the dragstart, which dragRowToRow's
    // synthetic events never notice.
    test('a folder dragged with the mouse from the folder tree moves to the folder it is dropped on',
        async ({ extensionPage, openSeeded, s3 }) => {
            await seedBucket(s3, ['logs/d1/a.log', 'logs/archive/.keep']);
            await openSeeded();
            await openExplorerView(extensionPage);
            await extensionPage.setViewportSize(DESKTOP_VIEWPORT);
            await extensionPage.locator(sel.feRowName('logs')).dblclick();
            await expect(extensionPage.locator(sel.feFolderNode('logs/d1'))).toBeVisible();

            await mouseDrag(extensionPage, sel.feFolderNode('logs/d1'), sel.feRow('archive'));

            await expect.poll(() => listKeys(s3), { timeout: 15_000 })
                .toEqual(['logs/archive/.keep', 'logs/archive/d1/a.log']);
        });

    test('a move between two buckets of one connection leaves nothing behind', async ({ extensionPage, openSeeded, s3 }) => {
        await clearBucket(s3, MINISTACK_SECOND_BUCKET);
        await seedBucket(s3, ['moveme.txt']);
        await seedBucket(s3, ['in/.keep'], MINISTACK_SECOND_BUCKET);
        await openSeeded();
        await openExplorerView(extensionPage);
        await extensionPage.setViewportSize(DESKTOP_VIEWPORT);

        const panes = extensionPage.locator(PANE);
        await extensionPage.locator(ADD_PANE).click();
        await expect(panes).toHaveCount(2);

        await pickStorage(extensionPage, panes.nth(1), { bucket: MINISTACK_SECOND_BUCKET });
        await expect(panes.nth(1).locator(sel.feRow('in'))).toBeVisible();

        await dragRowToRow(
            extensionPage,
            panes.nth(0).locator(sel.feRow('moveme.txt')),
            panes.nth(1).locator(sel.feRow('in')),
        );

        await expect.poll(() => listKeys(s3, MINISTACK_SECOND_BUCKET), { timeout: 20_000 })
            .toEqual(['in/.keep', 'in/moveme.txt']);
        // One connection means one permission, so a move stays a move.
        await expect.poll(() => listKeys(s3), { timeout: 20_000 }).toEqual([]);
    });

    // extensionPage is requested for ordering: its fixture resets storage, which
    // would otherwise wipe the destination record written here.
    test('a move across two connections copies and leaves the original', async ({ extensionPage, context, openSeeded, s3 }) => {
        await clearBucket(s3, MINISTACK_SECOND_BUCKET);
        await seedBucket(s3, ['moveme.txt'], MINISTACK_DEFAULT_BUCKET);
        await seedBucket(s3, ['in/.keep'], MINISTACK_SECOND_BUCKET);
        await setExtensionStorage(context, { [DESTINATION.storageKey]: DESTINATION.record });

        await openSeeded(SOURCE_OVERRIDES);
        await openExplorerView(extensionPage);
        await extensionPage.setViewportSize(DESKTOP_VIEWPORT);

        const panes = extensionPage.locator(PANE);
        await extensionPage.locator(ADD_PANE).click();
        await expect(panes).toHaveCount(2);

        // Both records are scoped, so picking the connection completes the choice and the
        // dialog closes on its own.
        await pickStorage(extensionPage, panes.nth(1), { connection: 'destination-conn' });
        await expect(panes.nth(1).locator(sel.feRow('in'))).toBeVisible();

        // No modifier: the gesture asks for a move.
        await dragRowToRow(
            extensionPage,
            panes.nth(0).locator(sel.feRow('moveme.txt')),
            panes.nth(1).locator(sel.feRow('in')),
        );

        await expect.poll(() => listKeys(s3, MINISTACK_SECOND_BUCKET), { timeout: 20_000 })
            .toEqual(['in/.keep', 'in/moveme.txt']);
        // The whole point: a move out of another connection is performed as a copy,
        // so the original is still there. Not a poll — a poll would pass on its first
        // read whatever happened afterwards.
        expect(await listKeys(s3, MINISTACK_DEFAULT_BUCKET)).toEqual(['moveme.txt']);
    });
});
