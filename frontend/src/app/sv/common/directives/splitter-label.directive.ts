import { AfterViewChecked, AfterViewInit, Directive, ElementRef, Input, NgZone, OnDestroy, OnInit, inject } from '@angular/core';
import { Splitter } from 'primeng/splitter';

/**
 * Puts a `p-splitter`'s separator semantics on the element that takes focus.
 *
 * PrimeNG 17 gives `role="separator"` to the gutter, which is focusable (`tabindex=-1`)
 * and so needs a value it never has, and gives `aria-valuenow` to the handle inside it,
 * which has no role to carry one. The handle is what Tab reaches and what the arrow keys
 * move, so the role, its range and its name move there.
 *
 * The value is the first panel's percentage. PrimeNG writes it while the user drags
 * (`prevSize`), but not for sizes set from outside: not its own first layout, and not a
 * later `panelSizes` assignment, such as the one `FileExplorerComponent` makes to restore a
 * collapsed folder pane. A drag edits the sizes array in place, while an assignment
 * replaces it, so a new array is what marks a size this directive has to write.
 *
 * PrimeNG also makes the panels focusable (`tabindex=-1`), which nothing here uses. A click on
 * a panel's empty space then focused the whole panel, and the next key press drew the
 * browser's focus ring around it. Without it, `KeepFocusDirective` gives that click to the list.
 *
 * A drag of the gutter is kept from becoming a drag of a row. The first move shifts the gutter off
 * the point that was pressed, and the browser then looks there for something draggable and finds
 * the file or folder row now under it. Its drag took the mouse events, the release among them, so
 * the gutter stopped short and then followed the pointer with no button held.
 *
 * The role and orientation are applied once: PrimeNG binds the gutter's role statically
 * and the handle's orientation to a constant, so neither is written again.
 */
@Directive({ selector: 'p-splitter[appSplitterLabel]', standalone: false })
export class SplitterLabelDirective implements OnInit, OnDestroy, AfterViewInit, AfterViewChecked {
    @Input({ alias: 'appSplitterLabel', required: true }) label!: string;

    private readonly splitter = inject(Splitter, { self: true });
    private handles: Element[] = [];
    private sizesShown?: number[];

    constructor(private el: ElementRef<HTMLElement>, private zone: NgZone) {}

    ngOnInit(): void {
        // Capture: before the row, which would announce the drag to its drop targets.
        this.zone.runOutsideAngular(() => this.el.nativeElement.addEventListener('dragstart', this.onDragStart, true));
    }

    ngOnDestroy(): void {
        this.el.nativeElement.removeEventListener('dragstart', this.onDragStart, true);
    }

    private readonly onDragStart = (event: DragEvent): void => {
        if (this.el.nativeElement.classList.contains('p-splitter-resizing')) {
            event.preventDefault();
            event.stopPropagation();
        }
    };

    ngAfterViewInit(): void {
        // PrimeNG 21 puts the splitter's classes and gutters on the host element itself.
        const splitter = this.el.nativeElement;
        splitter?.querySelectorAll(':scope > .p-splitterpanel').forEach(panel => panel.removeAttribute('tabindex'));
        const vertical = splitter?.classList.contains('p-splitter-horizontal');
        splitter?.querySelectorAll(':scope > .p-splitter-gutter').forEach(gutter => {
            gutter.removeAttribute('role');
            const handle = gutter.querySelector('.p-splitter-gutter-handle');
            if (!handle) {
                return;
            }
            handle.setAttribute('role', 'separator');
            // A side-by-side layout is divided by an upright line.
            handle.setAttribute('aria-orientation', vertical ? 'vertical' : 'horizontal');
            handle.setAttribute('aria-valuemin', '0');
            handle.setAttribute('aria-valuemax', '100');
            handle.setAttribute('aria-label', this.label);
            this.handles.push(handle);
        });
        this.showSizes();
    }

    ngAfterViewChecked(): void {
        this.showSizes();
    }

    private showSizes(): void {
        const sizes = this.splitter.panelSizes;
        if (sizes === this.sizesShown || typeof sizes?.[0] !== 'number') {
            return;
        }
        this.sizesShown = sizes;
        // Each handle's value is the panel before it; a two-panel splitter has one.
        this.handles.forEach((handle, i) => {
            const before = sizes.slice(0, i + 1).reduce((sum, size) => sum + size, 0);
            handle.setAttribute('aria-valuenow', String(Math.round(before)));
        });
    }
}
