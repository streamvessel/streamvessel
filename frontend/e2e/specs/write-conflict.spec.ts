import { test, expect } from '../fixtures/extension';
import { clearBucket, getObjectBody, listKeys, seedBucket } from '../helpers/s3';
import { expandFolder, openRowMenu } from '../helpers/explorer';
import { explorerRowByPath } from '../helpers/selectors';
import { pickFiles } from '../helpers/upload';

// A write onto a name the folder already holds asks first, and writes nothing over a file
// unless the user chose Replace. Every assertion reads MiniStack, not the view: the bug was that
// the bucket changed with nothing on screen saying so.

const dialog = '[data-testid="conflict-dialog"]';
// The three answers are buttons themselves; Cancel is a PrimeNG button wrapping one.
const choose = (choice: 'skip' | 'keep-both' | 'replace' | 'cancel') =>
    choice === 'cancel' ? '[data-testid="conflict-cancel"] button' : `[data-testid="conflict-${choice}"]`;

test.describe('Name conflicts (extension mode, MiniStack backend)', () => {
    test.beforeEach(async ({ s3 }) => {
        await clearBucket(s3);
    });

    test('upload: Skip keeps the file, Keep both adds a numbered copy, Replace overwrites', async ({ extensionPage, openSeeded, s3 }) => {
        await seedBucket(s3, ['hello.txt']);
        await openSeeded();

        await pickFiles(extensionPage, [{ name: 'hello.txt', content: 'second' }]);
        await expect(extensionPage.locator(dialog)).toContainText('hello.txt already exists');
        // Enter must never be what overwrites a file.
        await expect(extensionPage.locator(choose('skip'))).toBeFocused();
        await extensionPage.keyboard.press('Enter');
        await expect(extensionPage.locator(dialog)).toHaveCount(0);
        expect(await getObjectBody(s3, 'hello.txt')).toBe('seed:hello.txt');

        await pickFiles(extensionPage, [{ name: 'hello.txt', content: 'third' }]);
        await extensionPage.locator(choose('keep-both')).click();
        await expect.poll(() => listKeys(s3), { timeout: 10_000 }).toEqual(['hello (1).txt', 'hello.txt']);
        expect.soft(await getObjectBody(s3, 'hello (1).txt')).toBe('third');
        expect.soft(await getObjectBody(s3, 'hello.txt')).toBe('seed:hello.txt');

        await pickFiles(extensionPage, [{ name: 'hello.txt', content: 'fourth' }]);
        await extensionPage.locator(choose('replace')).click();
        await expect.poll(() => getObjectBody(s3, 'hello.txt'), { timeout: 10_000 }).toBe('fourth');
    });

    // A failed tree update only logs (Angular's ErrorHandler), so the console is read beside the row.
    test('upload: Replace over a file at the root updates its row in the tree-table', async ({ extensionPage, openSeeded, s3 }) => {
        await seedBucket(s3, ['hello.txt']);
        await openSeeded();
        const row = extensionPage.locator(explorerRowByPath('hello.txt'));
        // 14 B is 'seed:hello.txt'.
        await expect(row).toContainText('14 B');
        // Counted from here, so an error logged at startup is not this test's. NG0100 (the
        // upload dialog's title) is a dev-mode check, excluded for a run against a dev build.
        const appErrors: string[] = [];
        extensionPage.on('console', message => {
            const text = message.text();
            if (message.type() === 'error' && text.startsWith('ERROR') && !text.includes('NG0100')) {
                appErrors.push(text.split('\n')[0]);
            }
        });

        await pickFiles(extensionPage, [{ name: 'hello.txt', content: 'a longer replacement body' }]);
        await extensionPage.locator(choose('replace')).click();

        await expect.poll(() => getObjectBody(s3, 'hello.txt'), { timeout: 10_000 }).toBe('a longer replacement body');
        // Two independent readings of one failure: soft, so a regression reports both.
        await expect.soft(row).toContainText('25 B');
        expect.soft(appErrors).toEqual([]);
    });

    test('paste: asks once for the batch, and Cancel writes nothing', async ({ extensionPage, openSeeded, s3 }) => {
        await seedBucket(s3, ['a/one.txt', 'a/two.txt', 'a/three.txt', 'b/one.txt', 'b/two.txt']);
        await openSeeded();

        await expandFolder(extensionPage, 'a');
        await openRowMenu(extensionPage, 'a/one.txt', 'Copy');
        await openRowMenu(extensionPage, 'b', 'Paste');
        await expect(extensionPage.locator(dialog)).toContainText('one.txt already exists in b');
        await extensionPage.locator(choose('cancel')).click();
        await expect(extensionPage.locator(dialog)).toHaveCount(0);

        expect(await getObjectBody(s3, 'b/one.txt')).toBe('seed:b/one.txt');
        expect(await listKeys(s3)).toEqual(['a/one.txt', 'a/three.txt', 'a/two.txt', 'b/one.txt', 'b/two.txt']);
    });

    test('paste of a folder merges it and asks only about the files inside', async ({ extensionPage, openSeeded, s3 }) => {
        await seedBucket(s3, ['src/docs/one.txt', 'src/docs/new.txt', 'dst/docs/one.txt']);
        await openSeeded();

        await expandFolder(extensionPage, 'src');
        await openRowMenu(extensionPage, 'src/docs', 'Copy');
        await openRowMenu(extensionPage, 'dst', 'Paste');
        await expect(extensionPage.locator(dialog)).toContainText('docs/one.txt already exists in dst');
        await extensionPage.locator(choose('skip')).click();

        await expect.poll(() => listKeys(s3), { timeout: 15_000 }).toContain('dst/docs/new.txt');
        expect(await getObjectBody(s3, 'dst/docs/one.txt')).toBe('seed:dst/docs/one.txt');
    });
});
