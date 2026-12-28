import { Injectable, InjectionToken, inject } from '@angular/core';

/** How long a file may take to render before it is shown as source. */
export const RENDER_TIMEOUT_MS = 4000;

/**
 * Without a worker, only files up to this size render on the page. At this size even marked's
 * slowest inputs take under a second (8 KB of the quadratic `a&*` took 0.7 s with marked 18).
 */
export const IN_PAGE_LIMIT = 8 * 1024;

/** Why a file was not rendered; the editor shows the message when it falls back to Source. */
export class MarkdownRenderError extends Error {
    constructor(readonly reason: 'timeout' | 'failed' | 'too-large') {
        super(reason === 'timeout' ? 'This file took too long to render, so it is shown as source.'
            : reason === 'too-large' ? 'This file is too large to render here, so it is shown as source.'
                : "This file couldn't be rendered, so it is shown as source.");
        this.name = 'MarkdownRenderError';
    }
}

/** The part of `Worker` this service uses, so specs can fake it. */
export interface RenderWorker {
    postMessage(message: { id: number; text: string }): void;
    terminate(): void;
    onmessage: ((event: MessageEvent<{ id: number; html?: string; error?: string }>) => void) | null;
    onerror: ((event: Event) => void) | null;
}

/** Starts the worker, or returns undefined if it cannot. */
export const MARKDOWN_WORKER_FACTORY = new InjectionToken<() => RenderWorker | undefined>('MARKDOWN_WORKER_FACTORY', {
    providedIn: 'root',
    factory: () => () => {
        try {
            return new Worker(new URL('./markdown.worker', import.meta.url), { type: 'module' }) as RenderWorker;
        } catch {
            return undefined;
        }
    },
});

interface Pending {
    resolve: (html: string) => void;
    reject: (error: MarkdownRenderError) => void;
    timer: ReturnType<typeof setTimeout>;
    /** Kept only while in flight, to render on the page if the worker fails to load. */
    text: string;
}

/**
 * Renders Markdown in one worker shared by every preview. A render that takes longer than
 * RENDER_TIMEOUT_MS terminates the worker (the only way to stop marked mid-parse); the next render
 * starts a new one. If no worker can run, only files up to IN_PAGE_LIMIT render, on the page.
 */
@Injectable({ providedIn: 'root' })
export class MarkdownRendererService {
    private readonly startWorker = inject(MARKDOWN_WORKER_FACTORY);
    private worker: RenderWorker | undefined;
    /** No worker could run: render small files on the page. */
    private inPage = false;
    private nextId = 0;
    private readonly pending = new Map<number, Pending>();

    /** Returns unsanitized HTML; rejects with a MarkdownRenderError. */
    render(text: string): Promise<string> {
        const worker = this.inPage ? undefined : this.ensureWorker();
        if (!worker) {
            return this.renderInPage(text);
        }
        const id = ++this.nextId;
        return new Promise<string>((resolve, reject) => {
            const timer = setTimeout(() => this.timeOut(id), RENDER_TIMEOUT_MS);
            this.pending.set(id, { resolve, reject, timer, text });
            worker.postMessage({ id, text });
        });
    }

    private ensureWorker(): RenderWorker | undefined {
        if (this.worker) {
            return this.worker;
        }
        const worker = this.startWorker();
        if (!worker) {
            this.inPage = true;
            return undefined;
        }
        worker.onmessage = ({ data }) => this.answer(data);
        // The worker script failed to load (CSP, missing chunk): render waiting and later files
        // on the page, within the same limit.
        worker.onerror = () => {
            this.drop();
            this.inPage = true;
            this.drainPending(request => void this.renderInPage(request.text).then(request.resolve, request.reject));
        };
        this.worker = worker;
        return worker;
    }

    private answer(data: { id: number; html?: string; error?: string }): void {
        const request = this.settle(data.id);
        if (!request) {
            return;
        }
        if (data.error !== undefined || data.html === undefined) {
            request.reject(new MarkdownRenderError('failed'));
        } else {
            request.resolve(data.html);
        }
    }

    /** marked is still running: terminate the worker and fail everything queued behind it. */
    private timeOut(id: number): void {
        const request = this.settle(id);
        if (!request) {
            return;
        }
        this.drop();
        request.reject(new MarkdownRenderError('timeout'));
        this.drainPending(waiting => waiting.reject(new MarkdownRenderError('timeout')));
    }

    /** Settles every request still waiting and passes each to `then`. */
    private drainPending(then: (request: Pending) => void): void {
        for (const id of Array.from(this.pending.keys())) {
            then(this.settle(id));
        }
    }

    private settle(id: number): Pending | undefined {
        const request = this.pending.get(id);
        if (request) {
            clearTimeout(request.timer);
            this.pending.delete(id);
        }
        return request;
    }

    private drop(): void {
        this.worker?.terminate();
        this.worker = undefined;
    }

    /** Imports the parser lazily, since this fallback is rarely needed. */
    private async renderInPage(text: string): Promise<string> {
        if ((text ?? '').length > IN_PAGE_LIMIT) {
            throw new MarkdownRenderError('too-large');
        }
        const { renderMarkdown } = await import('./render-markdown');
        try {
            return renderMarkdown(text);
        } catch {
            throw new MarkdownRenderError('failed');
        }
    }
}
