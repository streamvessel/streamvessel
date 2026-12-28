import { ChangeDetectionStrategy, Component, DOCUMENT, effect, ElementRef, inject, input, ViewEncapsulation } from '@angular/core';
import { safeMarkdownFragment, stablePrefixLength } from './safe-markdown';

/**
 * Markdown that loads nothing (`safeMarkdownFragment`). While an answer streams, each finished block is
 * parsed once and only the text after the last one is parsed again; the whole answer is parsed once when it ends.
 */
@Component({
    selector: 'app-assistant-markdown',
    template: '',
    host: { class: 'assistant-markdown', 'data-testid': 'assistant-markdown' },
    encapsulation: ViewEncapsulation.None,
    changeDetection: ChangeDetectionStrategy.OnPush,
    standalone: false,
})
export class SafeMarkdownComponent {
    readonly content = input('');
    readonly isStreaming = input(false);

    private readonly host = inject(ElementRef<HTMLElement>);
    private readonly doc = inject(DOCUMENT);
    private readonly head = this.doc.createElement('div');
    private readonly tail = this.doc.createElement('div');
    private drawnHead: string | null = null;

    constructor() {
        this.head.className = this.tail.className = 'assistant-markdown-part';
        this.host.nativeElement.append(this.head, this.tail);
        effect(() => {
            const text = this.content() ?? '';
            const cut = this.isStreaming() ? stablePrefixLength(text) : text.length;
            const head = text.slice(0, cut);
            if (head !== this.drawnHead) {
                // Streaming, a new finished block is parsed alone and added; the end parses it all once.
                if (this.isStreaming() && this.drawnHead !== null && head.startsWith(this.drawnHead)) {
                    this.head.append(safeMarkdownFragment(head.slice(this.drawnHead.length), this.doc));
                } else {
                    this.head.replaceChildren(safeMarkdownFragment(head, this.doc));
                }
                this.drawnHead = head;
            }
            this.tail.replaceChildren(safeMarkdownFragment(text.slice(cut), this.doc));
        });
    }
}
