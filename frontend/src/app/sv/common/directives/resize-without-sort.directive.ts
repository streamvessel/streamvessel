import { Directive, ElementRef, NgZone, OnDestroy, OnInit } from '@angular/core';

/** A table's column handle; PrimeNG 21's tree-table still gives its handle the old name. */
export const COLUMN_RESIZER = '.p-datatable-column-resizer, .p-column-resizer';

/**
 * Keeps a column resize from sorting the column it resized.
 *
 * The handle sits inside the sortable header, so the click that ends a drag reaches the header
 * whenever the release lands on it, and PrimeNG sorts. PrimeNG 17 released onto its resize
 * indicator, which happened to keep the click off the header; 21 releases on the header. The
 * press decides: a click whose press began on a handle stops here, in the capture phase, before
 * the header sees it. Every press decides afresh, so a release outside the table leaves nothing
 * behind.
 */
@Directive({
    selector: '[appResizeWithoutSort]',
    standalone: false,
})
export class ResizeWithoutSortDirective implements OnInit, OnDestroy {
    private pressedOnResizer = false;

    constructor(private el: ElementRef<HTMLElement>, private zone: NgZone) {}

    ngOnInit(): void {
        this.zone.runOutsideAngular(() => {
            this.el.nativeElement.addEventListener('mousedown', this.onPress, true);
            this.el.nativeElement.addEventListener('click', this.onClick, true);
        });
    }

    ngOnDestroy(): void {
        this.el.nativeElement.removeEventListener('mousedown', this.onPress, true);
        this.el.nativeElement.removeEventListener('click', this.onClick, true);
    }

    private readonly onPress = (event: MouseEvent): void => {
        this.pressedOnResizer = !!(event.target as Element | null)?.closest?.(COLUMN_RESIZER);
    };

    private readonly onClick = (event: MouseEvent): void => {
        // A click from Enter or Space (detail 0) had no press, so a flag left by a drag released
        // outside the table must not swallow it.
        if (this.pressedOnResizer && event.detail > 0) {
            event.stopPropagation();
        }
        this.pressedOnResizer = false;
    };
}
