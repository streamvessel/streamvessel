import { Directive, ElementRef, EventEmitter, Input, NgZone, Output } from '@angular/core';

/** The smallest and largest size an edge allows, read when a resize starts. */
interface Limits {
    floor: number;
    ceiling: number;
}

/** How far one arrow key moves the edge. */
const KEY_STEP_PX = 16;

/**
 * A handle that resizes another element by dragging one of its edges, or with the arrow keys.
 * A `left` edge sets the element's `flex-basis` (it grows leftwards), a `top` edge its `height`
 * (it grows upwards). The drag runs outside the Angular zone and writes the size straight to the
 * element, so moving the pointer costs no change detection; the host hears where a drag starts and
 * ends, and a double-click, which asks it to go back to the default size.
 */
@Directive({
    selector: '[appResizeEdge]',
    standalone: true,
    host: {
        role: 'separator',
        tabindex: '0',
        '[attr.aria-orientation]': 'edge === "left" ? "vertical" : "horizontal"',
        '[attr.aria-label]': 'label',
        '(pointerdown)': 'onPointerDown($event)',
        '(keydown)': 'onKeydown($event)',
        '(dblclick)': 'resetSize.emit()',
    },
})
export class ResizeEdgeDirective {
    @Input({ alias: 'appResizeEdge', required: true }) edge: 'left' | 'top';
    @Input({ required: true }) target: HTMLElement;
    @Input({ required: true }) label: string;
    /** Read when a resize starts, like `max`: a number, or a function for a limit that depends on layout. */
    @Input() min: number | (() => number) = 0;
    /** Read when a resize starts, since it usually depends on the window. */
    @Input() max: () => number = () => Infinity;
    /** The user started to move the edge; the host may change the element first (the size is read before). */
    @Output() resizeStarted = new EventEmitter<void>();
    /** The size the user left it at, in pixels. */
    @Output() resized = new EventEmitter<number>();
    @Output() resetSize = new EventEmitter<void>();

    constructor(private el: ElementRef<HTMLElement>, private zone: NgZone) {}

    /** Writes a size to the element, within its limits, and answers what was written. */
    apply(px: number, limits = this.limits()): number {
        const size = Math.round(Math.max(limits.floor, Math.min(px, limits.ceiling)));
        this.target.style.setProperty(this.edge === 'left' ? 'flex-basis' : 'height', `${size}px`);
        return size;
    }

    protected onPointerDown(event: PointerEvent): void {
        if (event.button !== 0) return;
        event.preventDefault();
        const handle = this.el.nativeElement;
        handle.setPointerCapture?.(event.pointerId);
        const origin = this.position(event);
        // Taken on the first move: a click alone, or the two of a double-click, changes and keeps nothing.
        let resize: { start: number; limits: Limits } | null = null;
        let last = 0;
        handle.classList.add('resize-edge-dragging');
        this.zone.runOutsideAngular(() => {
            const move = (moved: PointerEvent) => {
                resize ??= this.begin();
                last = this.apply(resize.start + origin - this.position(moved), resize.limits);
            };
            const end = () => {
                handle.removeEventListener('pointermove', move);
                handle.removeEventListener('pointerup', end);
                handle.removeEventListener('pointercancel', end);
                handle.classList.remove('resize-edge-dragging');
                if (resize) this.zone.run(() => this.resized.emit(last));
            };
            handle.addEventListener('pointermove', move);
            handle.addEventListener('pointerup', end);
            handle.addEventListener('pointercancel', end);
        });
    }

    protected onKeydown(event: KeyboardEvent): void {
        const grow = this.edge === 'left' ? 'ArrowLeft' : 'ArrowUp';
        const shrink = this.edge === 'left' ? 'ArrowRight' : 'ArrowDown';
        if (event.key !== grow && event.key !== shrink) return;
        event.preventDefault();
        const { start, limits } = this.begin();
        this.resized.emit(this.apply(start + (event.key === grow ? KEY_STEP_PX : -KEY_STEP_PX), limits));
    }

    /**
     * Reads the size and the limits once, as the user takes the edge. The floor is the size itself
     * when that is already below `min`: taking the edge must not make it jump.
     */
    private begin(): { start: number; limits: Limits } {
        const start = this.size();
        const limits = this.limits();
        this.resizeStarted.emit();
        return { start, limits: { floor: Math.min(limits.floor, start), ceiling: limits.ceiling } };
    }

    private limits(): Limits {
        return { floor: typeof this.min === 'function' ? this.min() : this.min, ceiling: this.max() };
    }

    private size(): number {
        const box = this.target.getBoundingClientRect();
        return this.edge === 'left' ? box.width : box.height;
    }

    private position(event: PointerEvent): number {
        return this.edge === 'left' ? event.clientX : event.clientY;
    }
}
