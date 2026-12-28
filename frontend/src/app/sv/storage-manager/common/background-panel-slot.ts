import { ElementRef } from '@angular/core';
import { Observable, takeUntil } from 'rxjs';
import { BackgroundPanelSlotsService } from './background-panel-slots.service';

/**
 * Claims a slot for a non-modal panel and keeps it clear of the ones below it, and names
 * its dialog (see `nameBackgroundPanel`).
 *
 * Writes margin, not transform: PrimeNG animates an inline transform on enter and
 * would override a stylesheet one mid-animation.
 */
export function attachPanelSlot(
    host: ElementRef,
    slots: BackgroundPanelSlotsService,
    destroyed$: Observable<void>,
    label: string,
): void {
    nameBackgroundPanel(host, label);
    // Fails open outside a dialog — TestBed renders these components bare, and
    // ResizeObserver.observe(null) throws.
    const container: HTMLElement | null = host.nativeElement.closest('.p-dialog');
    if (!container) {
        return;
    }
    const slot = slots.claim();
    const observer = new ResizeObserver(() => slots.report(slot, container.offsetHeight));
    observer.observe(container);

    slots.offsetFor(slot).pipe(takeUntil(destroyed$)).subscribe(offset => {
        // Clearing, not writing 0: PrimeNG's positioned-dialog rule is margin .75rem
        // and an inline margin-bottom REPLACES it, so slot 0 must never write.
        container.style.marginBottom = offset ? `calc(0.75rem + ${offset}px)` : '';
    });

    destroyed$.subscribe(() => {
        observer.disconnect();
        slots.release(slot);
    });
}

/**
 * Names a progress panel's dialog and says it is not modal. The panels open with an
 * empty PrimeNG header, so `aria-labelledby` points at nothing until (for uploads) the
 * header is written, and PrimeNG marks every dynamic dialog `aria-modal`, which tells a
 * screen reader the page behind is inert while it is not. Both attributes are written once,
 * when the dialog is created, so these stay.
 */
export function nameBackgroundPanel(host: ElementRef, label: string): void {
    const dialog: HTMLElement | null = host.nativeElement.closest('[role="dialog"]');
    dialog?.setAttribute('aria-label', label);
    dialog?.setAttribute('aria-modal', 'false');
}
