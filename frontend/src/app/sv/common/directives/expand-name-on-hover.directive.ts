import { Directive, ElementRef, Inject, Input, NgZone, OnChanges, OnDestroy, OnInit, Renderer2 } from '@angular/core';
import { DOCUMENT } from '@angular/common';

/**
 * Shows the whole of a cut-off name in place while the pointer is on it: a copy of the label,
 * in the same spot and type, that runs on past the edge the label is cut at. It is drawn on the
 * body, fixed over the label, because every container between here and the page clips (a
 * scroller, its panel, the splitter). A name too long for the rest of the screen wraps on down
 * over the rows below, lifted to stay on screen, and one too tall even for that takes the
 * screen's whole width, so the whole of it can be read.
 *
 * Only for a name that is actually cut, and only for the eye: the label beside it still holds
 * the whole name for a screen reader, so the copy is aria-hidden and never takes the pointer.
 */
@Directive({
    selector: '[appExpandNameOnHover]',
    standalone: false,
})
export class ExpandNameOnHoverDirective implements OnInit, OnChanges, OnDestroy {

    /** The name to show: given, not read off the label, so an S3 key keeps any spaces it ends on. */
    @Input({ alias: 'appExpandNameOnHover', required: true }) name = '';

    private overlay: HTMLElement | null = null;
    private readonly unlisten: (() => void)[] = [];
    private unlistenScroll: (() => void) | null = null;
    /** Where the label was when the copy was drawn. */
    private shownAt: DOMRect | null = null;

    constructor(private el: ElementRef<HTMLElement>,
                private zone: NgZone,
                private renderer: Renderer2,
                @Inject(DOCUMENT) private doc: Document) {
    }

    // Outside the zone: hovering a row must not cost a change-detection pass.
    ngOnInit(): void {
        this.zone.runOutsideAngular(() => {
            const host = this.el.nativeElement;
            this.unlisten.push(
                this.renderer.listen(host, 'mouseenter', () => this.show()),
                this.renderer.listen(host, 'mouseleave', () => this.hide()),
                // The copy is fixed to where the label was: a click that moves the row would
                // leave it floating over something else (a scroll too, watched while it shows).
                this.renderer.listen(host, 'mousedown', () => this.hide()),
                // A scroll that moved the row hid the copy, and one that ends under a still
                // pointer brings no mouseenter: the next move shows it, unless it is a drag.
                this.renderer.listen(host, 'mousemove', (e: MouseEvent) => {
                    if (!e.buttons) {
                        this.show();
                    }
                }),
            );
        });
    }

    // A row a virtual scroller reuses for another item keeps its place and changes its name.
    ngOnChanges(): void {
        this.hide();
    }

    ngOnDestroy(): void {
        this.unlisten.forEach(stop => stop());
        this.hide();
    }

    private show(): void {
        const label = this.el.nativeElement;
        if (this.overlay || label.scrollWidth <= label.clientWidth) {
            return;
        }
        const box = label.getBoundingClientRect();
        const style = getComputedStyle(label);
        const viewport = this.doc.documentElement;
        const overlay = this.doc.createElement('div');
        overlay.className = 'sv-expanded-name';
        overlay.setAttribute('aria-hidden', 'true');
        const { opacity, ...fill } = this.lookOfRow(label);
        // A row marked cut is dimmed. The text dims with it but the box stays solid: a box
        // dimmed whole would let the rows it covers show through the name.
        const text = overlay.appendChild(this.doc.createElement('span'));
        text.textContent = this.name;
        text.style.opacity = opacity;
        Object.assign(overlay.style, {
            left: `${box.left}px`,
            top: `${box.top}px`,
            minHeight: `${box.height}px`,
            lineHeight: `${box.height}px`,
            maxWidth: `${viewport.clientWidth - box.left - 8}px`,
            maxHeight: `${viewport.clientHeight}px`,
            font: style.font,
            letterSpacing: style.letterSpacing,
            color: style.color,
            ...fill,
        });
        this.doc.body.appendChild(overlay);
        this.overlay = overlay;
        this.shownAt = box;
        if (overlay.getBoundingClientRect().height >= viewport.clientHeight && box.left > 8) {
            Object.assign(overlay.style, { left: '8px', maxWidth: `${viewport.clientWidth - 16}px` });
        }
        const overshoot = overlay.getBoundingClientRect().bottom - viewport.clientHeight;
        if (overshoot > 0) {
            overlay.style.top = `${Math.max(0, box.top - overshoot)}px`;
        }
        // Only while the copy shows, so the rows on screen do not each watch every scroll. Any
        // scroll anywhere fires it, the one that brought this row into view included, and lands
        // after the mouseenter it caused: only a scroll that moved the label takes the copy away.
        this.unlistenScroll = this.renderer.listen(this.doc, 'scroll', () => {
            const now = label.getBoundingClientRect();
            if (now.top !== this.shownAt!.top || now.left !== this.shownAt!.left) {
                this.hide();
            }
        }, { capture: true });
    }

    /**
     * What the row looks like behind the label, so the copy reads as the row continuing rather
     * than a bubble: the first solid fill up from the label, under any tints met on the way (a
     * selected or hovered row may only tint what is beneath it), and the opacity of everything
     * above it, so a row marked cut stays dimmed.
     */
    private lookOfRow(label: HTMLElement): { backgroundColor: string; backgroundImage: string; opacity: string } {
        const tints: string[] = [];
        let backgroundColor = '';
        let opacity = 1;
        for (let el: HTMLElement | null = label; el; el = el.parentElement) {
            const style = getComputedStyle(el);
            opacity *= Number(style.opacity);
            if (!backgroundColor) {
                // rgba(r, g, b, a), or the slash form newer colours take: color(srgb r g b / a).
                const alpha = /(?:rgba\(.*,|\/)\s*([\d.]+)\)$/.exec(style.backgroundColor);
                if (!alpha) {
                    backgroundColor = style.backgroundColor;
                } else if (Number(alpha[1]) > 0) {
                    tints.push(style.backgroundColor);
                }
            }
        }
        return {
            backgroundColor: backgroundColor || 'var(--surface-card, #ffffff)',
            backgroundImage: tints.map(tint => `linear-gradient(${tint}, ${tint})`).join(', '),
            opacity: String(opacity),
        };
    }

    private hide(): void {
        this.unlistenScroll?.();
        this.unlistenScroll = null;
        this.overlay?.remove();
        this.overlay = null;
        this.shownAt = null;
    }
}
