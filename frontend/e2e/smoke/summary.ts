import { readFileSync } from 'node:fs';
import type { TestInfo } from '@playwright/test';

/** The attachment name prefix that carries a reading from the spec to the summary. */
const READING = 'reading:';

/** What a scenario saw while it ran, attached to its result as `reading:<id>` (and `<id>-undo`). */
export interface Reading {
    masks: number;
    counts: number[];
    lists: number;
}

/** Files a scenario's reading on its result, where `summarize` finds it. */
export async function attachReading(info: TestInfo, id: string, reading: Reading): Promise<void> {
    await info.attach(`${READING}${id}`, { body: JSON.stringify(reading), contentType: 'application/json' });
}

interface JsonResult {
    status?: string;
    errors?: { message?: string }[];
    attachments?: { name: string; body?: string }[];
}
interface JsonSpec { title: string; file?: string; tests?: { results?: JsonResult[]; status?: string }[] }
interface JsonSuite { specs?: JsonSpec[]; suites?: JsonSuite[] }

const cell = (r?: Reading) => r ? `${r.masks} | ${r.counts.length ? r.counts.join(' ') : '–'} | ${r.lists}` : '– | – | –';
const plain = (text: string) => text.replace(/\u001b\[[0-9;]*m/g, '').replace(/\|/g, '\\|');

/** The run's results as a Markdown table: one row per scenario, with its readings and what broke. */
export function summarize(resultsJson: string): string {
    const rows: string[] = [];
    let passed = 0;
    const walk = (suite: JsonSuite) => {
        for (const spec of suite.specs ?? []) {
            if (!spec.file?.includes('transfer-ux')) { continue; }
            for (const test of spec.tests ?? []) {
                const result = test.results?.at(-1);
                const readings = new Map<string, Reading>();
                for (const attachment of result?.attachments ?? []) {
                    if (attachment.name.startsWith(READING) && attachment.body) {
                        readings.set(attachment.name.slice(READING.length),
                            JSON.parse(Buffer.from(attachment.body, 'base64').toString('utf8')) as Reading);
                    }
                }
                const id = spec.title.split(' ')[0];
                const ok = result?.status === 'passed';
                passed += ok ? 1 : 0;
                const broken = (result?.errors ?? []).map(error => plain((error.message ?? '').split('\n')[0])).filter(Boolean);
                const outcome = ok ? '✅ pass' : `❌ ${result?.status ?? test.status}${broken.length ? ': ' + broken.join('; ') : ''}`;
                rows.push(`| **${id}** ${plain(spec.title.slice(id.length + 1))} | ${outcome} | ${cell(readings.get(id))} | ${cell(readings.get(`${id}-undo`))} |`);
            }
        }
        (suite.suites ?? []).forEach(walk);
    };
    (JSON.parse(readFileSync(resultsJson, 'utf8')) as JsonSuite).suites?.forEach(walk);
    return [
        `## Transfer UX smoke test: ${passed} of ${rows.length} passed`,
        '',
        'Masks must be 0. Rows seen: the watched rows over time; steps mean rows left (or came back) one by one. '
            + 'Listings: list requests sent during the action.',
        '',
        '| Scenario | Result | Masks | Rows seen | Listings | Undo: masks | Undo: rows seen | Undo: listings |',
        '|---|---|---|---|---|---|---|---|',
        ...rows,
        '',
        'Videos: `videos/<scenario id>.webm` in the run\'s folder (on GitHub, the `transfer-ux-smoke` artifact).',
        '',
    ].join('\n');
}
