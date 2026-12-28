import { NgZone } from '@angular/core';

const OPEN_DIALOG = '.p-dialog';
const DIALOG_MASK = 'p-dialog-mask';
/** A popup menu or popover, which closes itself on a click outside it. */
const OPEN_POPUP = '.p-tieredmenu-overlay, .p-menu-overlay, .p-popover';
const OVERLAY = `${OPEN_POPUP}, ${OPEN_DIALOG}, .${DIALOG_MASK}`;

/**
 * Redraws after a PrimeNG overlay closes itself: a dialog on Escape or a mask press, a popup
 * menu or popover on a click outside it, and any of them once its fade ends.
 *
 * PrimeNG 21 binds those listeners, and the one that ends its animation, from the overlay's
 * animation hooks, which Angular runs outside its zone. They therefore run in the root zone: the
 * overlay hides, or ends its fade, and nothing redraws, so it stays in the page until some
 * unrelated event runs change detection. A popup left there, hidden, still counts as open to the
 * explorer's keys (`overlayOpen`), so the next key in the list was lost. These listeners are on
 * `window`, so they run after every document and element listener, and enter the zone only for
 * the events that can close an open overlay or end its animation, so no other key, press or
 * click costs a pass.
 *
 * Returns the function that removes them.
 */
export function redrawAfterOverlayListeners(zone: NgZone, view: Window): () => void {
    const onKeydown = (event: KeyboardEvent) => {
        if (event.key === 'Escape' && view.document.querySelector(OPEN_DIALOG)) {
            zone.run(() => undefined);
        }
    };
    const onMousedown = (event: MouseEvent) => {
        if (event.target instanceof Element && event.target.classList.contains(DIALOG_MASK)) {
            zone.run(() => undefined);
        }
    };
    // A popover listens for touchstart instead of click on iOS.
    const onClick = () => {
        if (view.document.querySelector(OPEN_POPUP)) {
            zone.run(() => undefined);
        }
    };
    const onAnimationEnd = (event: Event) => {
        if (event.target instanceof Element && event.target.matches(OVERLAY)) {
            zone.run(() => undefined);
        }
    };
    const listeners: [string, (event: Event) => void][] = [
        ['keydown', onKeydown], ['mousedown', onMousedown], ['click', onClick], ['touchstart', onClick],
        ['transitionend', onAnimationEnd], ['animationend', onAnimationEnd],
    ];
    zone.runOutsideAngular(() => {
        for (const [type, listener] of listeners) {
            view.addEventListener(type, listener, { passive: true });
        }
    });
    return () => {
        for (const [type, listener] of listeners) {
            view.removeEventListener(type, listener);
        }
    };
}
