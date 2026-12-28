import { gzipSync, zstdCompressSync } from 'node:zlib';
import type { Locator, Page } from '@playwright/test';

/** Types into the SQL view's Monaco editor and runs it. insertText skips Monaco's auto-closing. */
export async function runSql(page: Page, viewer: Locator, sql: string): Promise<void> {
    await viewer.getByTestId('log-viewer-sql').locator('.monaco-editor').click();
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.insertText(sql);
    await page.keyboard.press('ControlOrMeta+Enter');
}

/** A Cloudflare Logpush batch: gzipped NDJSON, times in nanoseconds, named for its window. */
export function logpushBatch(startMinute: number, statuses: number[], extra: Record<string, unknown> = {}): { key: string; body: Buffer } {
    const start = Date.UTC(2026, 9, 19, 12, startMinute);
    const stamp = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
    const lines = statuses.map((status, i) => JSON.stringify({
        EdgeStartTimestamp: (start + i * 1000) * 1e6,
        EdgeResponseStatus: status,
        ClientRequestMethod: 'GET',
        ClientRequestPath: status >= 500 ? '/api/broken' : '/ok',
        ClientCountry: i % 2 ? 'de' : 'us',
        RequestHeaders: { 'x-batch': String(startMinute), [`x-only-${startMinute}`]: 'varies per batch' },
        ...extra,
    }));
    return {
        key: `http_requests/20261019/${stamp(start)}_${stamp(start + 5 * 60_000)}_ab12cd34.log.gz`,
        body: gzipSync(Buffer.from(lines.join('\n') + '\n')),
    };
}

/** One event as Datadog archives it: its level in `status`, its time in `date`, its own fields under `attributes`. */
export function datadogEvent(date: string, status: string, message: string, code = 200): Record<string, unknown> {
    return {
        _id: `AY${date.slice(-6, -1)}`, date, host: 'i-0abc', service: 'checkout', status, message,
        tags: ['env:prod', 'source:python'], attributes: { http: { status_code: code }, user: { id: 7 } },
    };
}

/**
 * A Datadog log archive file of one hour: NDJSON under `datadog/dt=20261210/hour=HH/`, compressed
 * with zstd, Datadog's default, or gzip.
 */
export function datadogArchive(hour: number, compression: 'zst' | 'gz', events: Record<string, unknown>[]): { key: string; body: Buffer } {
    const text = Buffer.from(events.map(e => JSON.stringify(e)).join('\n') + '\n');
    return {
        key: `datadog/dt=20261210/hour=${hour}/archive_${hour}3201.1234.7dq1a9mnSya3bFotoErfxl.json.${compression}`,
        body: compression === 'zst' ? zstdCompressSync(text) : gzipSync(text),
    };
}
