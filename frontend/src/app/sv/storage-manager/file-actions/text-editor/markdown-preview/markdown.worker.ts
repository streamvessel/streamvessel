/// <reference lib="webworker" />
import { renderMarkdown } from './render-markdown';

/** Receives `{ id, text }`; replies `{ id, html }` or `{ id, error }`. */
addEventListener('message', ({ data }: MessageEvent<{ id: number; text: string }>) => {
    try {
        postMessage({ id: data.id, html: renderMarkdown(data.text) });
    } catch (error) {
        postMessage({ id: data.id, error: error instanceof Error ? error.message : String(error) });
    }
});
