import { test, expect } from '../fixtures/extension';
import { DESKTOP_VIEWPORT } from '../fixtures/constants';
import { pickStorage } from '../helpers/explorer';
import { clearBucket, getObjectBody, listKeys, seedBucket } from '../helpers/s3';
import { sel } from '../helpers/selectors';
import { dragPayloadOf, dragRowToRow, dropPayloadOnRow } from '../helpers/dnd';
import { setExtensionStorage } from '../helpers/extension-storage';
import { makeConnectionSeed } from '../helpers/connection-seed';
import { makeGitHubSeed } from '../helpers/github-seed';

// Extension mode only: the chromium-web mocked backend has no route for copy/move.
const PANE = 'app-explorer-pane';
const ADD_PANE = '[data-testid="add-pane"]';

const GITHUB_CONNECTION = 'e2e github';
const REPOSITORY = 'octocat/hello-world';

// Distinct from seedBucket's `seed:<key>` bodies, so the assertion cannot pass on an
// object some other spec left behind.
const FILE_BODY = 'bytes that left the repository\n';

// A whole app boot, a second pane, two repository listings and a relayed transfer do
// not fit the suite's 30s default. An LFS pointer, followed or missing its object, is
// checked in github.connector.spec.ts and file-copy-move.service.spec.ts.
test.describe.configure({ timeout: 60_000 });

test.describe('Dragging a file out of a repository (extension mode, MiniStack backend)', () => {
    const githubSeed = makeGitHubSeed(GITHUB_CONNECTION);
    const s3Seed = makeConnectionSeed();

    test.beforeEach(async ({ s3 }) => {
        await clearBucket(s3);
    });

    // A drag, not the clipboard: the clipboard carries the pane's scope with its
    // connector already on it, so it would pass with the fill-in reverted. Only a drag
    // arrives naming a connection and no connector.
    test('a file dragged from a repository pane arrives in the bucket', async ({
        extensionPage, context, extensionId, github, s3,
    }) => {
        // Two, and the one we pick is not the one the picker auto-selects: choosing a
        // value the dropdown already holds fires no change, and only that closes the dialog.
        github.state.repositories = ['acme/build-artifacts', REPOSITORY];
        github.state.fileContent = FILE_BODY;

        await seedBucket(s3, ['in/.keep', 'other/.keep']);

        // extensionPage first: its fixture resets chrome.storage, which would wipe
        // anything seeded before it.
        await setExtensionStorage(context, {
            ...githubSeed.storage,
            [s3Seed.storageKey]: s3Seed.record,
        });

        await extensionPage.setViewportSize(DESKTOP_VIEWPORT);
        // A full document load rather than a hash change: the seeded explorer_view is
        // read when the state service hydrates, which a same-document navigation races.
        await extensionPage.goto('about:blank');
        await extensionPage.goto(
            `chrome-extension://${extensionId}/index.html#/s3-explorer?open=${s3Seed.id}`);

        const panes = extensionPage.locator(PANE);
        await expect(panes.nth(0).locator(sel.feRow('in'))).toBeVisible({ timeout: 20_000 });

        await extensionPage.locator(ADD_PANE).click();
        await expect(panes).toHaveCount(2);

        // Both halves: a GitHub connection is never scoped, so picking the connection
        // alone leaves the dialog open on the repository list.
        await pickStorage(extensionPage, panes.nth(1),
            { connection: GITHUB_CONNECTION, bucket: REPOSITORY });

        await expect(panes.nth(1).locator(sel.feRow('code'))).toBeVisible({ timeout: 20_000 });
        await panes.nth(1).locator(sel.feRowName('code')).dblclick();
        await expect(panes.nth(1).locator(sel.feRow('main'))).toBeVisible({ timeout: 20_000 });
        await panes.nth(1).locator(sel.feRowName('main')).dblclick();
        await expect(panes.nth(1).locator(sel.feRow('README.md'))).toBeVisible({ timeout: 20_000 });

        await dragRowToRow(
            extensionPage,
            panes.nth(1).locator(sel.feRow('README.md')),
            panes.nth(0).locator(sel.feRow('in')),
        );

        await expect.poll(() => listKeys(s3), { timeout: 25_000 })
            .toEqual(['in/.keep', 'in/README.md', 'other/.keep']);
        // The stub answers every contents request with the same body, so presence alone
        // would pass on an empty object.
        expect(await getObjectBody(s3, 'in/README.md')).toBe(FILE_BODY);

        // The same drag arriving from another tab or window, whose panes are its own: what the
        // repository pane wrote, dropped once no pane here shows the repository. The payload
        // names no connector, so it is read through the one the connection was saved with.
        const payload = await dragPayloadOf(panes.nth(1).locator(sel.feRow('README.md')));
        expect(JSON.parse(payload).source.connector, 'a drag names no connector but This PC\'s').toBeUndefined();
        await panes.nth(1).locator('[data-testid="pane-close"]').click();
        await expect(panes).toHaveCount(1);
        await dropPayloadOnRow(panes.nth(0).locator(sel.feRow('other')), payload);

        await expect.poll(() => listKeys(s3), { timeout: 25_000 })
            .toEqual(['in/.keep', 'in/README.md', 'other/.keep', 'other/README.md']);
        expect(await getObjectBody(s3, 'other/README.md')).toBe(FILE_BODY);
    });
});
