/**
 * Where Monaco's workers come from, on every target.
 *
 * Left to itself, Monaco 0.58 starts its editor worker (diffs, links, word suggestions) from a
 * `blob:` module that imports the real script. The extension's CSP (`script-src 'self'`, all MV3
 * allows) and the desktop renderer's refuse a `blob:` worker, so Monaco fell back to running that
 * worker's code on the page. The editor survived it; a diff of two large files freezes the tab.
 *
 * `MonacoEnvironment.getWorkerUrl` does not help: Monaco wraps its answer in the same `blob:`.
 * `getWorker` is the one hook it uses as given, and it is asked for every worker, the language
 * ones included, so each is answered here with a worker bundled into the app's own
 * output (`new URL(…, import.meta.url)`, as the Markdown preview's worker is): a file of the app's
 * origin, which every target's policy allows, from `file://` on desktop too.
 */

/** The label Monaco gives its editor worker (`editorWorkerService`), which runs the diff. */
export const EDITOR_WORKER_LABEL = 'editorWorkerService';

/** The worker each language label is served by; any other label gets the editor worker. */
export type MonacoWorkerKind = 'editor' | 'json' | 'css' | 'html' | 'ts';

const LANGUAGE_WORKERS: Readonly<Record<string, MonacoWorkerKind>> = {
    json: 'json',
    css: 'css', scss: 'css', less: 'css',
    html: 'html', handlebars: 'html', razor: 'html',
    typescript: 'ts', javascript: 'ts',
};

export function workerKindFor(label: string): MonacoWorkerKind {
    return LANGUAGE_WORKERS[label] ?? 'editor';
}

/**
 * Starts one worker. Each `new URL` and its options stay literal: the bundler does not see a
 * worker otherwise, and the unit tests' Vite refuses options it cannot read statically.
 */
function startWorker(kind: MonacoWorkerKind): Worker {
    switch (kind) {
        case 'json': return new Worker(new URL('./json.worker', import.meta.url), { type: 'module' });
        case 'css': return new Worker(new URL('./css.worker', import.meta.url), { type: 'module' });
        case 'html': return new Worker(new URL('./html.worker', import.meta.url), { type: 'module' });
        case 'ts': return new Worker(new URL('./ts.worker', import.meta.url), { type: 'module' });
        default: return new Worker(new URL('./editor.worker', import.meta.url), { type: 'module' });
    }
}

export interface MonacoWorkerEnvironment {
    getWorker(moduleId: string, label: string): Worker;
}

/**
 * What `getWorker` answers with; replaceable in specs. The zone a worker is started in decides
 * nothing: zone.js binds a message handler to the zone it is assigned in, and Monaco assigns it
 * later, from wherever the editor that needed the worker was working. An editor kept outside the
 * Angular zone (the compare window's) gets its replies outside it.
 */
export function monacoWorkerEnvironment(start: (kind: MonacoWorkerKind, label: string) => Worker = kind => startWorker(kind)):
    MonacoWorkerEnvironment {
    return {
        getWorker: (_moduleId: string, label: string) => start(workerKindFor(label), label),
    };
}

/**
 * Sets `MonacoEnvironment` once Monaco has loaded (`onMonacoLoad`), before any editor exists;
 * Monaco reads it each time it starts a worker, so nothing earlier is needed.
 * Keeps any other field a host page may have put there.
 */
export function installMonacoWorkers(target: { MonacoEnvironment?: object } = globalThis as never): void {
    target.MonacoEnvironment = { ...(target.MonacoEnvironment ?? {}), ...monacoWorkerEnvironment() };
}
