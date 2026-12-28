import { EDITOR_WORKER_LABEL, MonacoWorkerKind, installMonacoWorkers, monacoWorkerEnvironment, workerKindFor } from './monaco-workers';

describe('Monaco workers', () => {
    it('serves the diff from the editor worker, and each language from its own', () => {
        expect(workerKindFor(EDITOR_WORKER_LABEL)).toBe('editor');
        expect(workerKindFor('json')).toBe('json');
        expect(workerKindFor('scss')).toBe('css');
        expect(workerKindFor('less')).toBe('css');
        expect(workerKindFor('handlebars')).toBe('html');
        expect(workerKindFor('javascript')).toBe('ts');
        expect(workerKindFor('typescript')).toBe('ts');
        // A label Monaco adds later still gets a worker that answers it, never none.
        expect(workerKindFor('something-new')).toBe('editor');
    });

    it('starts the worker Monaco asked for, under its label', () => {
        const started: Array<{ kind: MonacoWorkerKind; label: string }> = [];
        const worker = {} as Worker;
        const environment = monacoWorkerEnvironment((kind, label) => {
            started.push({ kind, label });
            return worker;
        });

        expect(environment.getWorker('workerMain.js', EDITOR_WORKER_LABEL)).toBe(worker);
        expect(environment.getWorker('workerMain.js', 'scss')).toBe(worker);
        expect(started).toEqual([{ kind: 'editor', label: EDITOR_WORKER_LABEL }, { kind: 'css', label: 'scss' }]);
    });

    it('answers with a Worker, never a URL Monaco would wrap in a blob:', () => {
        const target: { MonacoEnvironment?: Record<string, unknown> } = { MonacoEnvironment: { kept: true } };
        installMonacoWorkers(target);
        expect(typeof target.MonacoEnvironment['getWorker']).toBe('function');
        expect(target.MonacoEnvironment['getWorkerUrl']).toBeUndefined();
        expect(target.MonacoEnvironment['kept']).toBe(true);
    });

    it('starts a real editor worker from a URL of the app\'s own, not blob:', () => {
        const worker = monacoWorkerEnvironment().getWorker('workerMain.js', EDITOR_WORKER_LABEL);
        try {
            expect(worker).toBeInstanceOf(Worker);
        } finally {
            worker.terminate();
        }
    });
});
