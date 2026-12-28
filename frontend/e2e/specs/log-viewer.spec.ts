import { PutObjectCommand } from '@aws-sdk/client-s3';
import { test, expect } from '../fixtures/extension';
import { clearBucket } from '../helpers/s3';
import { sel } from '../helpers/selectors';
import { openFileRowKebab } from '../helpers/explorer';
import { MINISTACK_DEFAULT_BUCKET } from '../fixtures/ministack';
import { datadogArchive, datadogEvent as event, logpushBatch, runSql } from '../helpers/logs';

/**
 * The viewer end to end: DuckDB-wasm starting under the extension's CSP, its JSON reader loaded
 * from the extension's own files, and batches read from MiniStack through the SDK. The unit specs
 * fake all three, which is exactly where a build that ships without the wasm, or a manifest that
 * refuses to compile it, would fail.
 */
test.describe('Log viewer (extension mode, MiniStack backend)', () => {
    test.beforeEach(async ({ s3 }) => {
        await clearBucket(s3);
        // Header maps with different keys per batch: a STRUCT inferred from one refuses the next.
        for (const batch of [logpushBatch(0, [200, 200, 502, 404]), logpushBatch(5, [200, 503, 200])]) {
            await s3.send(new PutObjectCommand({ Bucket: MINISTACK_DEFAULT_BUCKET, Key: batch.key, Body: batch.body }));
        }
        await s3.send(new PutObjectCommand({
            Bucket: MINISTACK_DEFAULT_BUCKET, Key: 'http_requests/README.txt', Body: 'not a log',
        }));
    });

    test('loads a Logpush folder, filters it and answers SQL', async ({ extensionPage, openSeededExplorerView }) => {
        await openSeededExplorerView();

        await openFileRowKebab(extensionPage, 'http_requests');
        await extensionPage.getByRole('menuitem', { name: 'View logs' }).click();

        const viewer = extensionPage.getByTestId('log-viewer');
        await expect(viewer.getByTestId('log-viewer-status')).toContainText(/\b7 rows/, { timeout: 20_000 });
        await expect.soft(viewer.getByTestId('log-viewer-status')).toContainText(/\b2 files/);
        await expect.soft(viewer.getByTestId('log-viewer-row')).toHaveCount(7);
        // The nanosecond timestamp read as a time, newest first.
        await expect.soft(viewer.getByTestId('log-viewer-time').first()).toHaveText('2026-10-19 12:05:02.000');

        await viewer.getByTestId('log-viewer-view-events').click();
        await viewer.getByRole('button', { name: 'error', exact: true }).click();
        await expect(viewer.getByTestId('log-viewer-row')).toHaveCount(2);

        await viewer.getByTestId('log-viewer-row').first().click();
        const detail = viewer.getByTestId('log-viewer-detail');
        await expect(detail).toContainText('/api/broken');
        await viewer.getByRole('button', { name: 'error', exact: true }).click();
        await viewer.getByTestId('log-viewer-search').fill('DE');
        await viewer.getByTestId('log-viewer-search').press('Enter');
        await expect.soft(viewer.getByTestId('log-viewer-row'), 'values only, not field names').toHaveCount(3);
        await viewer.getByTestId('log-viewer-search').fill('Varies per');
        await viewer.getByTestId('log-viewer-search').press('Enter');
        await expect.soft(viewer.getByTestId('log-viewer-row'), 'a header value').toHaveCount(7);
        // Every row's header map holds the key x-batch: a nested field is searched by its values.
        // Last, so that the 7 rows after clearing the search cannot be this search's own.
        await viewer.getByTestId('log-viewer-search').fill('x-batch');
        await viewer.getByTestId('log-viewer-search').press('Enter');
        await expect.soft(viewer.getByTestId('log-viewer-status'), 'header keys, not values').toContainText(/\b0 rows/);
        await viewer.getByTestId('log-viewer-search').fill('');
        await viewer.getByTestId('log-viewer-search').press('Enter');
        await expect(viewer.getByTestId('log-viewer-row')).toHaveCount(7);

        // A key inside a header map, which loads as JSON: the filter reads it through a JSON pointer.
        await viewer.getByTestId('log-viewer-row').first().click();
        const header = viewer.getByTestId('log-viewer-detail').locator('.tree-line', { hasText: 'x-batch' });
        await header.hover();
        await header.getByTestId('log-viewer-include').click();
        await expect(viewer.getByTestId('log-viewer-chip')).toHaveText(/RequestHeaders\.x-batch equals 5/);
        await expect(viewer.getByTestId('log-viewer-row')).toHaveCount(3);

        // Add filter: field, operator and value, as the chips' panel asks for them.
        await viewer.getByTestId('log-viewer-add-filter').click();
        await extensionPage.getByTestId('log-viewer-filter-field').click();
        await extensionPage.getByRole('option', { name: 'EdgeResponseStatus' }).click();
        await extensionPage.getByTestId('log-viewer-filter-op').click();
        await extensionPage.getByRole('option', { name: '>=', exact: true }).click();
        await extensionPage.getByTestId('log-viewer-filter-value').fill('500');
        await extensionPage.getByTestId('log-viewer-filter-apply').click();
        await expect(viewer.getByTestId('log-viewer-row')).toHaveCount(1);

        // The same conditions as chips in the Table view's bar, and its query carried into the SQL view.
        await viewer.getByTestId('log-viewer-view-table').click();
        await expect.soft(viewer.getByTestId('log-viewer-chip')).toHaveCount(2);
        await expect(viewer.getByTestId('log-viewer-row')).toHaveCount(1);
        await viewer.getByTestId('log-viewer-show-sql').click();
        await viewer.getByTestId('log-viewer-open-sql').click();
        await expect.soft(viewer.getByTestId('log-viewer-sql')).toContainText('EdgeResponseStatus');
        await viewer.getByTestId('log-viewer-run').click();
        await expect.soft(viewer.getByTestId('log-viewer-sql-status')).toContainText(/^\s*1 row\b/);

        await runSql(extensionPage, viewer,
            'SELECT ClientRequestPath, count(*) AS n FROM log WHERE EdgeResponseStatus >= 500 GROUP BY 1');
        const resultRows = viewer.getByTestId('log-viewer-sql-result').locator('tbody tr');
        await expect(resultRows).toHaveCount(1);
        await expect.soft(resultRows.first().locator('td')).toHaveText(['/api/broken', '2']);
    });

    // Only the rows in view are drawn, and the rest are read as they scroll in: the last row of a
    // query far longer than one page is reached by scrolling, with a row unfolded on the way.
    test('scrolls through every row of a long query, drawing only those in view', async ({ extensionPage, openSeededExplorerView, s3 }) => {
        for (let batch = 0; batch < 3; batch++) {
            const { key, body } = logpushBatch(batch * 10, Array.from({ length: 150 }, (_, i) => i % 7 ? 200 : 502));
            await s3.send(new PutObjectCommand({ Bucket: MINISTACK_DEFAULT_BUCKET, Key: `long/${key.split('/').pop()}`, Body: body }));
        }
        await openSeededExplorerView();
        await openFileRowKebab(extensionPage, 'long');
        await extensionPage.getByRole('menuitem', { name: 'View logs' }).click();

        const viewer = extensionPage.getByTestId('log-viewer');
        await expect(viewer.getByTestId('log-viewer-status')).toContainText(/\b450 rows/, { timeout: 20_000 });
        await viewer.getByTestId('log-viewer-view-table').click();
        const rows = viewer.getByTestId('log-viewer-row');
        await expect(rows.first()).toBeVisible();
        expect.soft(await rows.count(), 'only the rows in view').toBeLessThan(100);

        await rows.first().click();
        await expect(viewer.getByTestId('log-viewer-detail')).toBeVisible();
        const viewport = viewer.locator('cdk-virtual-scroll-viewport');
        // The oldest row, the last of four pages; the autosize strategy settles as it measures.
        await expect(async () => {
            await viewport.evaluate(el => el.scrollTop = el.scrollHeight);
            await expect(viewer.getByTestId('log-viewer-time').last()).toHaveText('2026-10-19 12:00:00.000', { timeout: 500 });
        }).toPass({ timeout: 10_000 });
    });

    // A folder of more files than load without asking opens on its newest hour, with nothing to
    // choose first; the rest load from the timeline, and a file that arrives later is found and added.
    test('opens a large folder on its newest hour, loads the rest, and adds a new file', async ({ extensionPage, openSeededExplorerView, s3 }) => {
        test.setTimeout(120_000);
        const batches = Array.from({ length: 205 }, (_, i) => logpushBatch(i * 5, [200]));
        for (const { key, body } of batches) {
            await s3.send(new PutObjectCommand({ Bucket: MINISTACK_DEFAULT_BUCKET, Key: `big/${key.split('/').pop()}`, Body: body }));
        }
        await openSeededExplorerView();
        await openFileRowKebab(extensionPage, 'big');
        await extensionPage.getByRole('menuitem', { name: 'View logs' }).click();

        const viewer = extensionPage.getByTestId('log-viewer');
        const status = viewer.getByTestId('log-viewer-status');
        await expect(status).toContainText(/of 205 files/, { timeout: 30_000 });
        await expect.soft(viewer.getByTestId('log-viewer-time-range')).toHaveText(/Last hour/);

        await viewer.getByTestId('log-viewer-unloaded').first().click();
        await expect(status).toContainText(/\b205 rows · 205 files/, { timeout: 60_000 });

        const late = logpushBatch(205 * 5, [503]);
        await s3.send(new PutObjectCommand({ Bucket: MINISTACK_DEFAULT_BUCKET, Key: `big/${late.key.split('/').pop()}`, Body: late.body }));
        await viewer.getByTestId('log-viewer-check-new').click();
        await expect(viewer.getByTestId('log-viewer-new-files')).toHaveText(/1 new file · Load/);
        await viewer.getByTestId('log-viewer-new-files').click();
        await expect(status).toContainText(/\b206 rows · 206 files/, { timeout: 30_000 });
    });

    // More files than one insert takes: each batch's header map has other keys, and the column must
    // widen to JSON, which the row's tree opens and a path filter reads, not to STRUCT text. And a
    // field null throughout one batch, which DuckDB types JSON, must not turn the column to text.
    test('keeps header maps as objects across batches', async ({ extensionPage, openSeededExplorerView, s3 }) => {
        for (let minute = 0; minute < 10; minute++) {
            const batch = logpushBatch(minute, [200], { OriginResponseStatus: minute < 8 ? null : 502 });
            await s3.send(new PutObjectCommand({
                Bucket: MINISTACK_DEFAULT_BUCKET, Key: `many/${batch.key.split('/').pop()}`, Body: batch.body,
            }));
        }
        await openSeededExplorerView();
        await openFileRowKebab(extensionPage, 'many');
        await extensionPage.getByRole('menuitem', { name: 'View logs' }).click();

        const viewer = extensionPage.getByTestId('log-viewer');
        await expect(viewer.getByTestId('log-viewer-status')).toContainText(/\b10 rows/, { timeout: 20_000 });
        await viewer.getByTestId('log-viewer-view-events').click();
        // The oldest row came in the first batch, before the column widened.
        await viewer.getByTestId('log-viewer-row').last().click();
        const header = viewer.getByTestId('log-viewer-detail').locator('.tree-line', { hasText: 'x-batch' });
        await expect(header.getByTestId('log-viewer-tree-value')).toHaveText('0');
        await header.hover();
        await header.getByTestId('log-viewer-include').click();
        await expect(viewer.getByTestId('log-viewer-row')).toHaveCount(1);
        await expect.soft(viewer.getByTestId('log-viewer-time')).toHaveText('2026-10-19 12:00:00.000');

        await viewer.getByTestId('log-viewer-view-sql').click();
        await runSql(extensionPage, viewer, 'SELECT DISTINCT typeof(OriginResponseStatus) FROM log');
        await expect.soft(viewer.getByTestId('log-viewer-sql-result').locator('tbody tr td')).toHaveText(['BIGINT']);
    });

    // A field that is an object in one batch and a string in another, both ways round: as text the
    // objects would be DuckDB's STRUCT notation, which the row's tree cannot unfold. Files load
    // newest first, eight to a batch, and either batch may insert first; so the eight newest share
    // one shape and the two oldest the other, and each field meets the other shape across batches.
    test('keeps objects as objects when another batch has a string there', async ({ extensionPage, openSeededExplorerView, s3 }) => {
        for (let minute = 0; minute < 10; minute++) {
            const newest = minute >= 2;
            const batch = logpushBatch(minute, [200], {
                error: newest ? { code: 'E_UPSTREAM', retry: true } : 'plain failure',
                cause: newest ? 'timeout' : { code: 'E_DNS' },
                level: newest ? 'error' : { name: 'error' },
            });
            await s3.send(new PutObjectCommand({
                Bucket: MINISTACK_DEFAULT_BUCKET, Key: `mixed/${batch.key.split('/').pop()}`, Body: batch.body,
            }));
        }
        await openSeededExplorerView();
        await openFileRowKebab(extensionPage, 'mixed');
        await extensionPage.getByRole('menuitem', { name: 'View logs' }).click();

        const viewer = extensionPage.getByTestId('log-viewer');
        await expect(viewer.getByTestId('log-viewer-status')).toContainText(/\b10 rows/, { timeout: 20_000 });
        await viewer.getByTestId('log-viewer-view-events').click();
        const detail = viewer.getByTestId('log-viewer-detail');
        const line = (key: string) => detail.locator('.tree-line')
            .filter({ has: extensionPage.locator('.tree-key').and(extensionPage.getByText(key, { exact: true })) });
        const value = (key: string) => line(key).getByTestId('log-viewer-tree-value');

        // The newest row: an object in `error`, a string in `cause`.
        await viewer.getByTestId('log-viewer-row').first().click();
        await expect(value('code')).toHaveText('E_UPSTREAM');
        await expect.soft(value('retry')).toHaveText('true');
        await expect.soft(value('cause')).toHaveText('timeout');
        await viewer.getByTestId('log-viewer-row').first().click();
        await expect(detail).toHaveCount(0);

        // The oldest row: the other way round.
        await viewer.getByTestId('log-viewer-row').last().click();
        await expect.soft(value('code')).toHaveText('E_DNS');
        const plain = line('error');
        await expect(plain.getByTestId('log-viewer-tree-value')).toHaveText('plain failure');
        await plain.hover();
        await plain.getByTestId('log-viewer-include').click();
        await expect.soft(viewer.getByTestId('log-viewer-row')).toHaveCount(2);

        // The sidebar lists the field's strings without their quotes, and filtering on one is the same
        // condition the tree made: it replaces that one rather than adding one that matches nothing.
        await viewer.getByTestId('log-viewer-field')
            .filter({ has: extensionPage.locator('.log-field-label', { hasText: /^error$/ }) }).click();
        const listed = viewer.getByTestId('log-viewer-values').locator('.log-value', { hasText: 'plain failure' });
        await expect(listed.locator('.log-value-text')).toHaveText('plain failure');
        await listed.hover();
        await listed.getByTestId('log-viewer-value-include').click();
        await expect.soft(viewer.getByTestId('log-viewer-chip')).toHaveCount(1);
        await expect.soft(viewer.getByTestId('log-viewer-row')).toHaveCount(2);

        // So does a Table cell: the string, not its JSON.
        await viewer.getByTestId('log-viewer-view-table').click();
        await expect.soft(viewer.getByTestId('log-viewer-row').first()
            .getByRole('cell', { name: 'plain failure', exact: true })).toBeVisible();

        // A level that went JSON still reads as one: `"error"` with its quotes would be none, and
        // these rows would fall back to their status, 200, as info.
        await viewer.getByTestId('log-viewer-view-sql').click();
        await runSql(extensionPage, viewer, 'SELECT count(*) FROM log WHERE _level = \'error\'');
        await expect.soft(viewer.getByTestId('log-viewer-sql-result').locator('tbody tr td')).toHaveText(['8']);
    });

    test('opens a single batch from its own menu', async ({ extensionPage, openSeededExplorerView }) => {
        await openSeededExplorerView();
        await extensionPage.locator(sel.feRow('http_requests')).dblclick();
        await extensionPage.locator(sel.feRow('20261019')).dblclick();

        const name = logpushBatch(0, []).key.split('/').pop();
        await openFileRowKebab(extensionPage, name);
        await extensionPage.getByRole('menuitem', { name: 'View as log' }).click();

        await expect(extensionPage.getByTestId('log-viewer-status')).toContainText(/\b4 rows/, { timeout: 20_000 });
    });

    // Python's JSON loggers write `filename`, which DuckDB's own filename column refused, and a
    // field named like a derived column must not shadow it.
    test('loads a JSON log with filename and _ts fields', async ({ extensionPage, openSeededExplorerView, s3 }) => {
        const lines = [
            { asctime: '2026-10-19T12:00:00Z', levelname: 'INFO', filename: 'app.py', _ts: 'mine', _File: 'theirs', message: 'started' },
            { asctime: '2026-10-19T12:00:01Z', levelname: 'ERROR', filename: 'app.py', _ts: 'mine', _File: 'theirs', message: 'boom' },
        ];
        await s3.send(new PutObjectCommand({
            Bucket: MINISTACK_DEFAULT_BUCKET, Key: 'app.log', Body: lines.map(l => JSON.stringify(l)).join('\n'),
        }));
        await openSeededExplorerView();
        await openFileRowKebab(extensionPage, 'app.log');
        await extensionPage.getByRole('menuitem', { name: 'View as log' }).click();

        const viewer = extensionPage.getByTestId('log-viewer');
        await expect(viewer.getByTestId('log-viewer-status')).toContainText(/\b2 rows/, { timeout: 20_000 });
        await viewer.getByTestId('log-viewer-view-events').click();
        await viewer.getByRole('button', { name: 'error', exact: true }).click();
        await expect(viewer.getByTestId('log-viewer-row')).toHaveCount(1);
        // The derived Time cell, not the asctime column DuckDB also shows as a time.
        await expect.soft(viewer.getByTestId('log-viewer-time')).toHaveText('2026-10-19 12:00:01.000');

        // The log's own `_File` must not take the place of the file the row came from.
        await viewer.getByTestId('log-viewer-view-sql').click();
        await runSql(extensionPage, viewer, 'SELECT DISTINCT _file, _File_field FROM log');
        await expect.soft(viewer.getByTestId('log-viewer-sql-result').locator('tbody tr td')).toHaveText(['app.log', 'theirs']);
    });

    // App Platform's console output, as streamvessel/collector's Worker writes it: no level field,
    // the level only in the header of Spring's line, and a lower-case "error" in the text.
    test('reads the level of a forwarded console line from its header', async ({ extensionPage, openSeededExplorerView, s3 }) => {
        const lines = [
            { timestamp: '2026-10-21T14:20:50.607Z', message: '2026-10-21T14:20:50.607Z  INFO 1 --- [           main] c.s.be.App : no error so far', attrs: { component: 'web' } },
            { timestamp: '2026-10-21T14:21:35.406Z', message: '2026-10-21T14:21:35.406Z ERROR 1 --- [omcat-handler-0] c.s.be.Api : boom', attrs: { component: 'web' } },
            // The JVM's own unified logging, ahead of Spring's banner.
            { timestamp: '2026-10-21T14:22:00.000Z', message: '[0.306s][warning][aot                ] Failed to link AdapterHandlerEntry', attrs: { component: 'web' } },
        ];
        await s3.send(new PutObjectCommand({
            Bucket: MINISTACK_DEFAULT_BUCKET, Key: 'web.log', Body: lines.map(l => JSON.stringify(l)).join('\n'),
        }));
        await openSeededExplorerView();
        await openFileRowKebab(extensionPage, 'web.log');
        await extensionPage.getByRole('menuitem', { name: 'View as log' }).click();

        const viewer = extensionPage.getByTestId('log-viewer');
        await expect(viewer.getByTestId('log-viewer-status')).toContainText(/\b3 rows/, { timeout: 20_000 });
        await viewer.getByTestId('log-viewer-view-sql').click();
        await runSql(extensionPage, viewer, 'SELECT _level FROM log ORDER BY _ts');
        await expect(viewer.getByTestId('log-viewer-sql-result').locator('tbody tr td')).toHaveText(['info', 'error', 'warn']);
    });

    // Datadog's log archive: JSON lines, gzip or zstd, under dt=/hour= folders, the level in `status`,
    // the time in `date`, and the event's attributes nested.
    test('loads a Datadog log archive folder', async ({ extensionPage, openSeededExplorerView, s3 }) => {
        // gzip, and zstd, Datadog's default for a new archive, which the viewer decodes itself.
        const archives = [
            datadogArchive(14, 'gz', [event('2026-12-10T14:31:16.003Z', 'info', 'order placed'),
                event('2026-12-10T14:31:17.000Z', 'error', 'payment failed', 502)]),
            datadogArchive(15, 'zst', [event('2026-12-10T15:02:00.500Z', 'ok', 'health check'),
                event('2026-12-10T15:02:01.000Z', 'warn', 'slow')]),
        ];
        for (const archive of archives) {
            await s3.send(new PutObjectCommand({ Bucket: MINISTACK_DEFAULT_BUCKET, Key: archive.key, Body: archive.body }));
        }
        await openSeededExplorerView();
        await openFileRowKebab(extensionPage, 'datadog');
        await extensionPage.getByRole('menuitem', { name: 'View logs' }).click();

        const viewer = extensionPage.getByTestId('log-viewer');
        await expect(viewer.getByTestId('log-viewer-status')).toContainText(/\b4 rows/, { timeout: 20_000 });
        await expect.soft(viewer.getByTestId('log-viewer-status')).toContainText(/\b2 files/);
        await expect.soft(viewer.getByTestId('log-viewer-time').first()).toHaveText('2026-12-10 15:02:01.000');

        await viewer.getByTestId('log-viewer-view-sql').click();
        await runSql(extensionPage, viewer, `SELECT _level, json_extract_string(to_json(attributes), '$.user.id') FROM log ORDER BY _ts`);
        await expect.soft(viewer.getByTestId('log-viewer-sql-result').locator('tbody tr td'))
            .toHaveText(['info', '7', 'error', '7', 'info', '7', 'warn', '7']);
    });

    // Fourteen folders down, with a name that says only "an hour": resource logs as JSON lines, and a
    // flow log as one document of records.
    test('loads an Azure Monitor archive from the folder it starts at', async ({ extensionPage, openSeededExplorerView, s3 }) => {
        const dir = 'resourceId=/SUBSCRIPTIONS/S/RESOURCEGROUPS/G/PROVIDERS/MICROSOFT.KEYVAULT/VAULTS/DEMO/y=2026/m=12/d=24';
        const line = (time: string, level: string) => ({ time, level, operationName: 'SecretGet', properties: { id: 7 } });
        const lines = [line('2026-12-24T08:01:07Z', 'Informational'), line('2026-12-24T08:02:07Z', 'Error')];
        for (const [hour, Body] of [
            ['08', lines.map(l => JSON.stringify(l)).join('\n') + '\n'],
            ['09', JSON.stringify({ records: [line('2026-12-24T09:00:00Z', 'Warning')] })],
        ]) {
            await s3.send(new PutObjectCommand({ Bucket: MINISTACK_DEFAULT_BUCKET, Key: `${dir}/h=${hour}/m=00/PT1H.json`, Body }));
        }
        await openSeededExplorerView();
        await openFileRowKebab(extensionPage, 'resourceId=');
        await extensionPage.getByRole('menuitem', { name: 'View logs' }).click();

        const viewer = extensionPage.getByTestId('log-viewer');
        await expect(viewer.getByTestId('log-viewer-status')).toContainText(/\b3 rows/, { timeout: 20_000 });
        await viewer.getByTestId('log-viewer-view-sql').click();
        await runSql(extensionPage, viewer, 'SELECT _level, operationName FROM log ORDER BY _ts');
        await expect(viewer.getByTestId('log-viewer-sql-result').locator('tbody tr td'))
            .toHaveText(['info', 'SecretGet', 'error', 'SecretGet', 'warn', 'SecretGet']);
    });

    // read_text refused a whole file over one byte that is not UTF-8.
    test('loads a text access log holding a byte that is not UTF-8', async ({ extensionPage, openSeededExplorerView, s3 }) => {
        const body = Buffer.concat([
            Buffer.from('1.2.3.4 - - [19/Oct/2026:12:02:00 +0000] "GET /ok HTTP/1.1" 200 12 "-" "curl"\n'),
            Buffer.from('1.2.3.4 - - [19/Oct/2026:12:03:00 +0000] "GET /bad'), Buffer.from([0xff]),
            Buffer.from(' HTTP/1.1" 502 12 "-" "curl"\n'),
        ]);
        await s3.send(new PutObjectCommand({ Bucket: MINISTACK_DEFAULT_BUCKET, Key: 'access.log', Body: body }));
        await openSeededExplorerView();
        await openFileRowKebab(extensionPage, 'access.log');
        await extensionPage.getByRole('menuitem', { name: 'View as log' }).click();

        const viewer = extensionPage.getByTestId('log-viewer');
        await expect(viewer.getByTestId('log-viewer-status')).toContainText(/\b2 rows/, { timeout: 20_000 });
        const newest = viewer.getByTestId('log-viewer-row').first();
        await expect.soft(newest.getByTestId('log-viewer-time')).toHaveText('2026-10-19 12:03:00.000');
        await expect.soft(newest).toContainText('error');
    });
});
