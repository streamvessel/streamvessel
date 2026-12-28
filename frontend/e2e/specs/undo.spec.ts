import { test, expect } from '../fixtures/extension';
import { clearBucket, listKeys, seedBucket } from '../helpers/s3';
import { expandFolder, openRowMenu } from '../helpers/explorer';

// A delete waits five seconds behind an Undo before anything is sent, and a move or a
// rename can be put back. Every assertion reads MiniStack: the row on screen is not the file.

const bar = '[data-testid="undo-bar"]';
/** Past the five seconds a delete waits. */
const PAST_DELETE_DELAY_MS = 6000;
const undoButton = '[data-testid="undo-action"] button, button[data-testid="undo-action"]';

test.describe('Undo (extension mode, MiniStack backend)', () => {
    test.beforeEach(async ({ s3, extensionPage }) => {
        await clearBucket(s3);
        // A fake clock lets a test skip the delete's wait. The reload makes zone.js wrap the
        // fake timers, as it wraps the real ones.
        await extensionPage.clock.install();
        await extensionPage.reload();
    });

    test('a delete left alone is sent once the five seconds are up', async ({ extensionPage, openSeeded, s3 }) => {
        await seedBucket(s3, ['a.txt', 'b.txt']);
        await openSeeded();

        await openRowMenu(extensionPage, 'a.txt', 'Delete');
        await expect(extensionPage.locator(bar)).toContainText('Deleted a.txt');
        expect.soft(await listKeys(s3)).toEqual(['a.txt', 'b.txt']);

        await extensionPage.clock.fastForward(PAST_DELETE_DELAY_MS);
        await expect.poll(() => listKeys(s3), { timeout: 15_000 }).toEqual(['b.txt']);
        await expect(extensionPage.locator(bar)).toHaveCount(0);
    });

    test('a cut and paste moves back on Undo', async ({ extensionPage, openSeeded, s3 }) => {
        await seedBucket(s3, ['a/file.txt', 'b/.placeholder']);
        await openSeeded();

        await expandFolder(extensionPage, 'a');
        await openRowMenu(extensionPage, 'a/file.txt', 'Cut');
        await openRowMenu(extensionPage, 'b', 'Paste');
        await expect.poll(() => listKeys(s3), { timeout: 15_000 }).toEqual(['b/.placeholder', 'b/file.txt']);
        await expect(extensionPage.locator(bar)).toContainText('Moved file.txt to b');
        // The clipboard clears once the move succeeds, so nothing is left dimmed.
        await expect.soft(extensionPage.locator('tr.is-cut')).toHaveCount(0);

        await extensionPage.locator(undoButton).click();

        await expect.poll(() => listKeys(s3), { timeout: 15_000 }).toEqual(['a/file.txt', 'b/.placeholder']);
    });
});
