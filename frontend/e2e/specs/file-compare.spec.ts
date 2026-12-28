import { PutObjectCommand } from '@aws-sdk/client-s3';
import { test, expect } from '../fixtures/extension';
import { clearBucket } from '../helpers/s3';
import { sel } from '../helpers/selectors';
import { MINISTACK_DEFAULT_BUCKET } from '../fixtures/ministack';
import { watchMonacoWorkers } from '../helpers/monaco-workers';

/**
 * Comparing two files in the extension (bucket versioning R1): the diff opens
 * and Monaco runs it in a worker started from the extension's own files. Under the extension's CSP
 * Monaco's own blob: worker is refused, and the main-thread fallback would freeze the tab on two
 * large files.
 */
test.describe('Compare two files (extension mode, MiniStack backend)', () => {
    test.beforeEach(async ({ s3 }) => {
        await clearBucket(s3);
        await s3.send(new PutObjectCommand({
            Bucket: MINISTACK_DEFAULT_BUCKET, Key: 'a.yaml', Body: 'name: demo\nreplicas: 2\nport: 8080\n',
        }));
        await s3.send(new PutObjectCommand({
            Bucket: MINISTACK_DEFAULT_BUCKET, Key: 'b.yaml', Body: 'name: demo\nreplicas: 4\nport: 8080\n',
        }));
    });

    test('Select for compare, then Compare with, diffs in a worker of the extension\'s own', async ({ extensionPage, openSeededExplorerView }) => {
        const watch = watchMonacoWorkers(extensionPage);
        await openSeededExplorerView();

        await extensionPage.locator(sel.feRow('a.yaml')).click({ button: 'right' });
        await extensionPage.getByRole('menuitem', { name: 'Select for compare' }).click();
        await extensionPage.locator(sel.feRow('b.yaml')).click({ button: 'right' });
        await extensionPage.getByRole('menuitem', { name: 'Compare with \'a.yaml\'' }).click();

        const diff = extensionPage.getByTestId('file-diff');
        await expect(diff.getByTestId('compare-position')).toHaveText('Difference 1 of 1', { timeout: 20_000 });
        await expect.soft(diff.getByTestId('compare-left-name')).toHaveText('a.yaml');
        await expect.soft(diff.locator('.sv-diff-changed-line').first()).toBeVisible();

        expect(watch.workers.length).toBeGreaterThan(0);
        expect(watch.workers.every(url => url.startsWith('chrome-extension://'))).toBe(true);
        expect(watch.fallbacks).toEqual([]);
    });
});
