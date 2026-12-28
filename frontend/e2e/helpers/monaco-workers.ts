import type { Page } from '@playwright/test';
import { expect } from '@playwright/test';

/** What Monaco logs once when it cannot start a worker and runs the worker's code on the page. */
export const MAIN_THREAD_FALLBACK = 'Falling back to loading web worker code in main thread';

export interface MonacoWorkerWatch {
    /** The URL of every worker the page started since the watch began. */
    readonly workers: string[];
    /** Monaco's fallback warnings, which must stay empty. */
    readonly fallbacks: string[];
}

/** Records the page's workers and Monaco's fallback warning. Start it before Monaco loads. */
export function watchMonacoWorkers(page: Page): MonacoWorkerWatch {
    const watch = { workers: [] as string[], fallbacks: [] as string[] };
    page.on('worker', worker => watch.workers.push(worker.url()));
    page.on('console', message => {
        if (message.text().includes(MAIN_THREAD_FALLBACK)) { watch.fallbacks.push(message.text()); }
    });
    return watch;
}

/**
 * Diffs two small texts with the page's own Monaco, which only its editor worker does, and
 * answers the changes it found. Monaco must already be loaded (an editor has opened).
 */
export async function diffInPage(page: Page): Promise<number> {
    return page.evaluate(() => new Promise<number>((resolve, reject) => {
        type Monaco = typeof import('monaco-editor');
        const monaco = (window as unknown as { monaco: Monaco }).monaco;
        const host = document.createElement('div');
        host.style.cssText = 'position:fixed;left:-2000px;top:0;width:800px;height:400px';
        document.body.appendChild(host);
        const original = monaco.editor.createModel('one\ntwo\nthree\n', 'plaintext');
        const modified = monaco.editor.createModel('one\n2\nthree\nfour\n', 'plaintext');
        const editor = monaco.editor.createDiffEditor(host, { renderSideBySide: true });
        const done = (changes: number | Error) => {
            editor.dispose();
            original.dispose();
            modified.dispose();
            host.remove();
            if (changes instanceof Error) { reject(changes); } else { resolve(changes); }
        };
        const timer = setTimeout(() => done(new Error('Monaco computed no diff within 15 s')), 15_000);
        editor.onDidUpdateDiff(() => {
            clearTimeout(timer);
            done(editor.getLineChanges()?.length ?? 0);
        });
        editor.setModel({ original, modified });
    }));
}

/**
 * Monaco's diff ran in a worker started from a file of the app's own: not a `blob:` one, which
 * the extension's and the desktop's CSP refuse, and not Monaco's main-thread fallback.
 */
export async function expectDiffInWorker(page: Page, watch: MonacoWorkerWatch): Promise<void> {
    expect(await diffInPage(page)).toBe(2);
    await expect.poll(() => watch.workers.length, { message: 'a worker started' }).toBeGreaterThan(0);
    expect(watch.workers.filter(url => url.startsWith('blob:'))).toEqual([]);
    expect(watch.fallbacks).toEqual([]);
}
