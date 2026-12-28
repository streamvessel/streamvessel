import { PutObjectCommand } from '@aws-sdk/client-s3';
import { test, expect, resetUserData } from '../fixtures/electron-app';
import { MINISTACK_DEFAULT_BUCKET } from '../fixtures/ministack';
import { rowByName, sel } from '../helpers/selectors';
import { createConnection } from '../helpers/connection-dialog';
import { openExplorerView } from '../helpers/explorer';
import { clearBucket, getMinistackS3 } from '../helpers/s3';
import { provisionMinistack } from '../helpers/ministack-provision';
import { expectDiffInWorker, watchMonacoWorkers } from '../helpers/monaco-workers';

/**
 * The renderer's CSP (`script-src 'self'`) refuses the blob: worker Monaco starts by itself, so the
 * diff ran on the page. Its workers now come from files beside the renderer, which `file://` loads.
 */

const s3 = getMinistackS3();

test.beforeAll(async () => {
    resetUserData();
    await provisionMinistack();
    await clearBucket(s3);
    await s3.send(new PutObjectCommand({
        Bucket: MINISTACK_DEFAULT_BUCKET, Key: 'config.json', Body: '{\n  "enabled": true\n}\n',
    }));
    await s3.send(new PutObjectCommand({
        Bucket: MINISTACK_DEFAULT_BUCKET, Key: 'config-next.json', Body: '{\n  "enabled": false\n}\n',
    }));
});

test.afterAll(async () => {
    await clearBucket(s3);
    resetUserData();
});

test('Monaco\'s diff runs in a worker started from file://, not on the page', async ({ appPage }) => {
    const watch = watchMonacoWorkers(appPage);
    const name = 'desktop monaco';
    await createConnection(appPage, { name });
    await appPage.locator(`${rowByName(name)} ${sel.connectionRowOpen}`).click();
    await openExplorerView(appPage);
    await appPage.locator(sel.feRow('config.json')).dblclick();
    await expect(appPage.locator('.monaco-editor').first()).toContainText('"enabled": true', { timeout: 20_000 });

    await expectDiffInWorker(appPage, watch);
    expect(watch.workers.every(url => url.startsWith('file://'))).toBe(true);
});

// Compare two files (bucket versioning R1) opens the diff, which runs in the same worker
// from file://.
test('comparing two files diffs them in a worker started from file://', async ({ appPage }) => {
    const watch = watchMonacoWorkers(appPage);
    const name = 'desktop compare';
    await createConnection(appPage, { name });
    await appPage.locator(`${rowByName(name)} ${sel.connectionRowOpen}`).click();
    await openExplorerView(appPage);

    await appPage.locator(sel.feRow('config.json')).click({ button: 'right' });
    await appPage.getByRole('menuitem', { name: 'Select for compare' }).click();
    await appPage.locator(sel.feRow('config-next.json')).click({ button: 'right' });
    await appPage.getByRole('menuitem', { name: 'Compare with \'config.json\'' }).click();

    const diff = appPage.getByTestId('file-diff');
    await expect(diff.getByTestId('compare-position')).toHaveText('Difference 1 of 1', { timeout: 20_000 });
    expect(watch.workers.length).toBeGreaterThan(0);
    expect(watch.workers.every(url => url.startsWith('file://'))).toBe(true);
    expect(watch.fallbacks).toEqual([]);
});
