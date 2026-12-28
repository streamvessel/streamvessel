import { test, expect } from '../fixtures/extension';
import { expandFolder } from '../helpers/explorer';
import { clearBucket, listKeys, seedBucket } from '../helpers/s3';
import { dragRowToRow, dropFilesOnRow } from '../helpers/dnd';
import { explorerRowByPath, sel } from '../helpers/selectors';

test.describe('Drag and drop in S3 explorer (extension mode, MiniStack backend)', () => {
    test.beforeEach(async ({ s3 }) => {
        // Bucket is shared across tests; chrome.storage is reset per test by the
        // extensionPage fixture, but S3 state isn't — wipe before each test.
        await clearBucket(s3);
    });

    test('Move file across folders via drag-and-drop', async ({ extensionPage, openSeeded, s3 }) => {
        await seedBucket(s3, ['a/file.txt', 'b/.placeholder']);

        await openSeeded();
        await expandFolder(extensionPage, 'a');
        await expandFolder(extensionPage, 'b');

        await dragRowToRow(
            extensionPage,
            explorerRowByPath('a/file.txt'),
            explorerRowByPath('b'),
        );

        await expect.poll(() => listKeys(s3), { timeout: 10_000 })
            .toEqual(['b/.placeholder', 'b/file.txt']);
    });

    test('External files dropped on a folder upload to that prefix', async ({ extensionPage, openSeeded, s3 }) => {
        await seedBucket(s3, ['b/.placeholder']);

        await openSeeded();
        await expandFolder(extensionPage, 'b');

        await dropFilesOnRow(extensionPage, explorerRowByPath('b'), [
            { name: 'one.txt', content: '1' },
            { name: 'two.txt', content: '2' },
            { name: 'three.txt', content: '3' },
        ]);

        await expect.poll(() => listKeys(s3), { timeout: 10_000 })
            .toEqual(['b/.placeholder', 'b/one.txt', 'b/three.txt', 'b/two.txt']);
    });

    test('External drop on empty bucket uploads at root prefix', async ({ extensionPage, openSeeded, s3 }) => {
        // Bucket is already empty (cleared in beforeEach + we don't seed).

        await openSeeded();
        // Not the row alone: it is drawn, and visible, before the explorer has its connection, and
        // until then it refuses a drop, as it must, having nowhere to send the files. The title is
        // drawn once the connection is known and the bucket listed.
        await expect(extensionPage.locator(sel.explorerEmptyTitle)).toBeVisible();

        await dropFilesOnRow(extensionPage, sel.explorerEmptyRow, [
            { name: 'root.txt', content: 'root' },
        ]);

        await expect.poll(() => listKeys(s3), { timeout: 10_000 })
            .toEqual(['root.txt']);
    });

    // A file row is not a destination — its drop target is the containing folder —
    // so both drops below resolve their target from the row they LAND on. The bug was
    // the first one silently resolving to the dragged file's own key.
    //
    // Goes red on the pre-fix guard only because MiniStack accepts a same-key
    // CopyObject with no MetadataDirective; real S3 answers InvalidRequest, which is
    // why AWS lost nothing. If the image pin tightens toward AWS, the copy errors,
    // the delete never runs, and this passes with that bug back.
    test('A file row resolves its drop target from the row, not the dragged item', async ({ extensionPage, openSeeded, s3 }) => {
        await seedBucket(s3, ['a/file.txt', 'a/other.txt', 'b/keep.txt']);

        await openSeeded();
        await expandFolder(extensionPage, 'a');
        await expandFolder(extensionPage, 'b');

        // Refused: the target resolves to 'a/', where the file already is.
        await dragRowToRow(
            extensionPage,
            explorerRowByPath('a/file.txt'),
            explorerRowByPath('a/other.txt'),
        );

        // Allowed, and the barrier that makes the refusal above provable. A fixed
        // sleep then asserting absence passes just as well when the drag did nothing
        // at all — a missing [item] binding, a selector that matched a parent. This
        // second drop must have a visible effect, and it can only run if the first
        // one left a/file.txt alone.
        await dragRowToRow(
            extensionPage,
            explorerRowByPath('a/file.txt'),
            explorerRowByPath('b/keep.txt'),
        );

        await expect.poll(() => listKeys(s3), { timeout: 10_000 })
            .toEqual(['a/other.txt', 'b/file.txt', 'b/keep.txt']);
    });
});
