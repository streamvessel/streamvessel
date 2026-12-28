import { Marked } from 'marked';

/**
 * Markdown to unsanitized HTML; the caller sanitizes. Runs in `markdown.worker.ts`, because marked
 * can take very long on some inputs (48 KB of `a&*` took 25 s with marked 18) or overflow its stack.
 *
 * The preview has its own `Marked` instance: ngx-markdown's `parse` applies renderers through
 * `marked.use`, which changes the global `marked` shared by the rest of the app. Task checkboxes
 * become glyphs because Angular's sanitizer drops `<input>`.
 */
const parser = new Marked({
    gfm: true,
    renderer: {
        checkbox: ({ checked }) => `<span class="md-task">${checked ? '☑' : '☐'}</span>`,
    },
});

export function renderMarkdown(text: string): string {
    return parser.parse(text ?? '', { async: false });
}
