import { Directive, ElementRef, Inject, NgZone, OnDestroy, OnInit, DOCUMENT } from '@angular/core';
import { KEYBOARD_LIST, OPEN_MODAL, POPUPS } from './selectors';

/** Overlays that may hold focus on the explorer's behalf. */
const EXPLORER_OVERLAYS = `${POPUPS}, .p-dialog-mask`;

function canTakeFocus(element: HTMLElement): boolean {
    return !element.matches(':disabled') && !element.closest('[inert]') && element.getClientRects().length > 0;
}

/**
 * Puts focus back inside the explorer when a dialog or menu closes or the focused control
 * disappears, and on a click that would otherwise leave it on the page.
 */
@Directive({
    selector: '[appKeepFocus]',
    standalone: false,
})
export class KeepFocusDirective implements OnInit, OnDestroy {
    /** Where focus goes back to; null once the user has moved outside the explorer. */
    private lastInside: HTMLElement | null = null;
    private lastPane: HTMLElement | null = null;
    private focused: HTMLElement | null = null;
    private overlay: HTMLElement | null = null;
    private pending = false;
    private modal: Element | null = null;
    private focusOutTimer?: ReturnType<typeof setTimeout>;
    private observer?: MutationObserver;

    constructor(private el: ElementRef<HTMLElement>,
                private zone: NgZone,
                @Inject(DOCUMENT) private doc: Document) {}

    ngOnInit(): void {
        this.zone.runOutsideAngular(() => {
            this.doc.addEventListener('focusin', this.onFocusIn, true);
            this.doc.addEventListener('pointerdown', this.onPointerDown, true);
            this.doc.addEventListener('focusout', this.onFocusOut, true);
            this.el.nativeElement.addEventListener('click', this.onClick);
            this.observer = new MutationObserver(this.onMutation);
            this.observer.observe(this.doc.body, { childList: true, subtree: true });
        });
    }

    ngOnDestroy(): void {
        this.doc.removeEventListener('focusin', this.onFocusIn, true);
        this.doc.removeEventListener('pointerdown', this.onPointerDown, true);
        this.doc.removeEventListener('focusout', this.onFocusOut, true);
        this.el.nativeElement.removeEventListener('click', this.onClick);
        this.observer?.disconnect();
        clearTimeout(this.focusOutTimer);
    }

    private readonly onFocusIn = (event: FocusEvent): void => {
        const target = event.target;
        if (!(target instanceof HTMLElement)) {
            return;
        }
        this.focused = target;
        this.overlay = target.closest<HTMLElement>(EXPLORER_OVERLAYS);
        if (this.overlay) {
            return;
        }
        if (this.el.nativeElement.contains(target)) {
            this.lastInside = target;
            this.lastPane = target.closest<HTMLElement>('app-explorer-pane') ?? this.lastPane;
        } else {
            this.lastInside = null;
        }
    };

    private readonly onPointerDown = (event: PointerEvent): void => {
        const target = event.target as HTMLElement;
        if (!this.el.nativeElement.contains(target) && !target.closest?.(EXPLORER_OVERLAYS)) {
            this.lastInside = null;
        }
    };

    private readonly onClick = (event: MouseEvent): void => {
        // The body, or the page's main region: the skip link's target takes focus from any click in it.
        if (!this.doc.activeElement?.contains(this.el.nativeElement)) {
            return;
        }
        const pane = (event.target as HTMLElement).closest?.('app-explorer-pane');
        pane?.querySelector<HTMLElement>(KEYBOARD_LIST)?.focus({ preventScroll: true });
    };

    // Runs on every DOM change under the body: keep the early returns cheap.
    private readonly onMutation = (): void => {
        if (this.pending) {
            if (!this.modal?.isConnected) {
                this.restore();
            }
            return;
        }
        if (!this.focused || this.focused.isConnected) {
            return;
        }
        this.focused = null;
        this.pending = true;
        this.restore();
    };

    private readonly onFocusOut = (event: FocusEvent): void => {
        const target = event.target;
        if (event.relatedTarget || !(target instanceof HTMLElement) || !this.el.nativeElement.contains(target)) {
            return;
        }
        clearTimeout(this.focusOutTimer);
        this.focusOutTimer = setTimeout(() => {
            if (this.doc.activeElement === this.doc.body && (!target.isConnected || !canTakeFocus(target))) {
                this.pending = true;
                this.restore();
            }
        });
    };

    private restore(): void {
        if (!this.lastInside || this.doc.activeElement !== this.doc.body) {
            this.pending = false;
            return;
        }
        if (this.overlay?.isConnected) {
            return;
        }
        this.modal = this.doc.querySelector(OPEN_MODAL);
        if (this.modal) {
            return;
        }
        this.pending = false;
        if (this.lastInside.isConnected) {
            this.lastInside.focus({ preventScroll: true });
        }
        if (this.doc.activeElement === this.doc.body) {
            this.activeList()?.focus({ preventScroll: true });
        }
    }

    private activeList(): HTMLElement | null {
        const shell = this.el.nativeElement;
        const pane = shell.querySelector<HTMLElement>('app-explorer-pane.focused-pane')
            ?? (this.lastPane?.isConnected ? this.lastPane : null);
        return (pane ?? shell).querySelector<HTMLElement>(KEYBOARD_LIST);
    }
}
