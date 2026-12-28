import type { Mock } from 'vitest';
import { fakeAsync, flushMicrotasks, TestBed, tick } from '@angular/core/testing';
import { IN_PAGE_LIMIT, MARKDOWN_WORKER_FACTORY, MarkdownRendererService, MarkdownRenderError, RENDER_TIMEOUT_MS, RenderWorker, } from './markdown-renderer.service';
import { renderMarkdown } from './render-markdown';

/** Answers as the real worker does, or holds a message to answer later, or never. */
class FakeWorker implements RenderWorker {
    onmessage: RenderWorker['onmessage'] = null;
    onerror: RenderWorker['onerror'] = null;
    received: Array<{
        id: number;
        text: string;
    }> = [];
    terminated = false;
    answers = true;

    postMessage(message: {
        id: number;
        text: string;
    }): void {
        this.received.push(message);
        if (this.answers) {
            queueMicrotask(() => this.reply(message.id, { html: renderMarkdown(message.text) }));
        }
    }

    reply(id: number, data: {
        html?: string;
        error?: string;
    }): void {
        this.onmessage?.({ data: { id, ...data } } as MessageEvent);
    }

    terminate(): void {
        this.terminated = true;
    }
}

describe('MarkdownRendererService', () => {
    let workers: FakeWorker[];
    let start: Mock;
    let service: MarkdownRendererService;

    function setUp(factory: () => RenderWorker | undefined) {
        workers = [];
        start = vi.fn().mockImplementation(factory);
        TestBed.configureTestingModule({ providers: [{ provide: MARKDOWN_WORKER_FACTORY, useValue: start }] });
        service = TestBed.inject(MarkdownRendererService);
    }

    const newWorker = () => {
        const worker = new FakeWorker();
        workers.push(worker);
        return worker;
    };

    it('renders in the worker, one worker for every file', async () => {
        setUp(newWorker);
        expect(await service.render('# One')).toBe(renderMarkdown('# One'));
        expect(await service.render('# Two')).toBe(renderMarkdown('# Two'));
        expect(start).toHaveBeenCalledTimes(1);
        expect(workers[0].received.map(m => m.text)).toEqual(['# One', '# Two']);
    });

    it('ends a worker that does not answer in time, and starts a new one for the next file', fakeAsync(() => {
        // The first worker never answers (like marked on a quadratic input); the next one does.
        setUp(() => {
            const worker = newWorker();
            worker.answers = workers.length > 1;
            return worker;
        });
        let failure: unknown;
        void service.render('*a '.repeat(10)).catch(error => failure = error);
        tick(RENDER_TIMEOUT_MS);
        expect(workers[0].terminated).toBe(true);
        expect(failure).toEqual(new MarkdownRenderError('timeout'));

        let html: string;
        void service.render('# Next').then(result => html = result);
        flushMicrotasks();
        expect(start).toHaveBeenCalledTimes(2);
        expect(html).toBe(renderMarkdown('# Next'));
    }));

    it('rejects what the worker could not parse, keeping the worker', async () => {
        setUp(() => {
            const worker = newWorker();
            worker.answers = false;
            return worker;
        });
        const pending = service.render('>>>>>');
        workers[0].reply(workers[0].received[0].id, { error: 'Maximum call stack size exceeded' });
        await expect(pending).rejects.toEqual(new MarkdownRenderError('failed'));
        expect(workers[0].terminated).toBe(false);
    });

    it('renders small files on the page where no worker starts, and refuses larger ones', async () => {
        setUp(() => undefined);
        expect(await service.render('# Small')).toBe(renderMarkdown('# Small'));
        await expect(service.render('x'.repeat(IN_PAGE_LIMIT + 1))).rejects.toEqual(new MarkdownRenderError('too-large'));
    });

    it('falls back to the page when the worker\'s script fails to load, for what waits and what follows', async () => {
        setUp(() => {
            const worker = newWorker();
            worker.answers = false;
            return worker;
        });
        const waiting = service.render('# Waiting');
        workers[0].onerror?.(new Event('error'));
        expect(await waiting).toBe(renderMarkdown('# Waiting'));
        expect(await service.render('# After')).toBe(renderMarkdown('# After'));
        expect(start).toHaveBeenCalledTimes(1);
        expect(workers[0].terminated).toBe(true);
    });
});
