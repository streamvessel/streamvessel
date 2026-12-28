import { PutObjectCommand } from '@aws-sdk/client-s3';
import { test, expect, resetUserData } from '../fixtures/electron-app';
import { MINISTACK_DEFAULT_BUCKET } from '../fixtures/ministack';
import { rowByName, sel } from '../helpers/selectors';
import { createConnection } from '../helpers/connection-dialog';
import { openExplorerView, openFileRowKebab } from '../helpers/explorer';
import { clearBucket, getMinistackS3 } from '../helpers/s3';
import { provisionMinistack } from '../helpers/ministack-provision';
import { logpushBatch, runSql } from '../helpers/logs';

/**
 * The log viewer in the desktop app: DuckDB-wasm's worker and wasm, and the vendored JSON reader,
 * loaded from the file:// renderer's own `assets/duckdb`. The desktop app once hid the viewer on
 * the belief that a file:// page could start neither; log-viewer.spec.ts covers the viewer itself.
 */

const s3 = getMinistackS3();

test.beforeAll(async () => {
    resetUserData();
    await provisionMinistack();
    await clearBucket(s3);
    for (const { key, body } of [logpushBatch(0, [200, 200, 502, 404]), logpushBatch(5, [200, 503, 200])]) {
        await s3.send(new PutObjectCommand({ Bucket: MINISTACK_DEFAULT_BUCKET, Key: key, Body: body }));
    }
});

test.afterAll(async () => {
    await clearBucket(s3);
    resetUserData();
});

test('loads a folder of gzipped logs into DuckDB and answers SQL', async ({ appPage }) => {
    const name = 'desktop logs';
    await createConnection(appPage, { name });
    await appPage.locator(`${rowByName(name)} ${sel.connectionRowOpen}`).click();
    await openExplorerView(appPage);

    await openFileRowKebab(appPage, 'http_requests');
    await appPage.getByRole('menuitem', { name: 'View logs' }).click();

    const viewer = appPage.getByTestId('log-viewer');
    await expect(viewer.getByTestId('log-viewer-status')).toContainText(/\b7 rows/, { timeout: 30_000 });
    await expect.soft(viewer.getByTestId('log-viewer-status')).toContainText(/\b2 files/);
    // The nanosecond timestamp read as a UTC time, newest first.
    await expect.soft(viewer.getByTestId('log-viewer-time').first()).toHaveText('2026-10-19 12:05:02.000');

    await viewer.getByTestId('log-viewer-view-sql').click();
    await runSql(appPage, viewer,
        'SELECT ClientRequestPath, count(*) AS n FROM log WHERE EdgeResponseStatus >= 500 GROUP BY 1');
    const resultRows = viewer.getByTestId('log-viewer-sql-result').locator('tbody tr');
    await expect(resultRows).toHaveCount(1);
    await expect.soft(resultRows.first().locator('td')).toHaveText(['/api/broken', '2']);
});
