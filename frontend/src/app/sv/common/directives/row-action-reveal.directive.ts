import { Directive, ElementRef, HostListener, Input, NgZone, OnDestroy, Renderer2 } from '@angular/core';

export const ROW_ACTION_LONG_PRESS_MS = 500;

const MOVE_TOLERANCE_PX = 10;

/**
 * Gives touch and pen users the row-action affordance that mouse users get from
 * hover. The target is focused after a deliberate press; its normal click then
 * opens the menu. A mouse right-click opens the same menu through the same
 * control, so the two can never offer different actions. The browser's own menu
 * stays suppressed for every pointer: a touch long press fires contextmenu too,
 * and there it must only reveal the control.
 */
@Directive({
    selector: '[appRowActionReveal]',
    standalone: false,
    // What styles.scss hangs the row's quiet-at-rest ⋮ on.
    host: { class: 'sv-row-actions' },
})
export class RowActionRevealDirective implements OnDestroy {

    @Input({ required: true }) appRowActionReveal!: HTMLButtonElement;

    private timer: ReturnType<typeof setTimeout> | null = null;
    private pointerId: number | null = null;
    private startX = 0;
    private startY = 0;
    private lastPointerType = '';
    private menuFrame = 0;
    private unlistenMove: (() => void) | null = null;

    constructor(private host: ElementRef<HTMLElement>,
                private zone: NgZone,
                private renderer: Renderer2) {}

    @HostListener('pointerdown', ['$event'])
    onPointerDown(event: PointerEvent): void {
        this.lastPointerType = event.pointerType;
        if (event.pointerType === 'mouse' || event.button !== 0
            || (event.target as HTMLElement | null)?.closest('[data-no-row-action]')) {
            return;
        }
        this.cancelPress();
        this.pointerId = event.pointerId;
        this.startX = event.clientX;
        this.startY = event.clientY;
        this.timer = setTimeout(() => this.reveal(), ROW_ACTION_LONG_PRESS_MS);
        // Only while a press is held, and outside the zone: every pointer move over the rows
        // would otherwise cost a change-detection pass, and cancelling a press changes nothing
        // a template reads.
        this.zone.runOutsideAngular(() => {
            this.unlistenMove = this.renderer.listen(this.host.nativeElement, 'pointermove',
                (move: PointerEvent) => this.onPointerMove(move));
        });
    }

    private onPointerMove(event: PointerEvent): void {
        if (event.pointerId !== this.pointerId) {
            return;
        }
        if (Math.hypot(event.clientX - this.startX, event.clientY - this.startY) > MOVE_TOLERANCE_PX) {
            this.cancelPress();
        }
    }

    @HostListener('pointerup', ['$event'])
    @HostListener('pointercancel', ['$event'])
    onPointerEnd(event: PointerEvent): void {
        if (event.pointerId === this.pointerId) {
            this.cancelPress();
        }
    }

    @HostListener('contextmenu', ['$event'])
    onContextMenu(event: MouseEvent): void {
        event.preventDefault();
        // Consumed: only the press that raised this contextmenu may speak for it.
        const pointerType = this.lastPointerType;
        this.lastPointerType = '';
        if (pointerType === 'touch' || pointerType === 'pen') {
            return;
        }
        // The press focuses the list, and the browser scrolls the focused list on the next
        // frame; an overlay hides on any scroll of its ancestors, so open after it.
        cancelAnimationFrame(this.menuFrame);
        this.menuFrame = requestAnimationFrame(() => this.appRowActionReveal.click());
    }

    @HostListener('focusout', ['$event'])
    onFocusOut(event: FocusEvent): void {
        if (!this.host.nativeElement.contains(event.relatedTarget as Node | null)) {
            this.host.nativeElement.classList.remove('row-action-revealed');
        }
    }

    @HostListener('click', ['$event'])
    onClick(event: MouseEvent): void {
        // After a touch/pen long press, the browser synthesizes a click that
        // bubbles up. If the row was revealed by our long-press detector, that
        // click would navigate (e.g. folder select in FolderTreeComponent).
        // Suppress it so revealing the kebab doesn't change the current folder.
        if (this.host.nativeElement.classList.contains('row-action-revealed')) {
            event.stopPropagation();
            // Consume the reveal too: a touch tap on a non-focusable label
            // never fires focusout, so a stale class would swallow the next tap.
            this.host.nativeElement.classList.remove('row-action-revealed');
        }
    }

    ngOnDestroy(): void {
        cancelAnimationFrame(this.menuFrame);
        this.cancelPress();
    }

    private reveal(): void {
        this.timer = null;
        this.host.nativeElement.classList.add('row-action-revealed');
        this.appRowActionReveal.focus({ preventScroll: true });
    }

    private cancelPress(): void {
        if (this.timer !== null) {
            clearTimeout(this.timer);
            this.timer = null;
        }
        this.unlistenMove?.();
        this.unlistenMove = null;
        this.pointerId = null;
    }
}
