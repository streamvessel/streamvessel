import {
    Directive, ElementRef, NgZone, OnChanges, OnDestroy, OnInit, inject, input, output,
} from '@angular/core';

/**
 * Emits when its element comes within `margin` px below the visible area: that of the nearest
 * ancestor that scrolls, such as a dialog's content, else the window. Observes outside the
 * Angular zone; only an emission enters it. An observer reports changes only, so a new `recheck`
 * value observes again to report an element still in view.
 */
@Directive({ selector: '[appNearViewport]' })
export class NearViewportDirective implements OnInit, OnChanges, OnDestroy {
    private readonly element = inject(ElementRef<HTMLElement>);
    private readonly zone = inject(NgZone);

    /** How far below the visible area counts as near, as CSS pixels. */
    readonly margin = input(600);
    /** Any value; a new one asks again whether the element is near. */
    readonly recheck = input<unknown>(undefined);
    readonly appNearViewport = output<void>();

    private observer?: IntersectionObserver;

    ngOnInit(): void {
        if (typeof IntersectionObserver === 'undefined') return;
        this.zone.runOutsideAngular(() => {
            this.observer = new IntersectionObserver(entries => {
                if (entries.some(entry => entry.isIntersecting)) {
                    this.zone.run(() => this.appNearViewport.emit());
                }
            }, { root: scrollingAncestor(this.element.nativeElement), rootMargin: `0px 0px ${this.margin()}px 0px` });
            this.observer.observe(this.element.nativeElement);
        });
    }

    ngOnChanges(): void {
        if (!this.observer) return;
        this.observer.unobserve(this.element.nativeElement);
        this.observer.observe(this.element.nativeElement);
    }

    ngOnDestroy(): void {
        this.observer?.disconnect();
    }
}

/** The nearest ancestor whose content scrolls, or null for the window. Inside one, an element
 *  below its visible area is clipped, so the window alone would never see it come near. */
function scrollingAncestor(element: HTMLElement): HTMLElement | null {
    for (let parent = element.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
        const overflow = getComputedStyle(parent).overflowY;
        if (overflow === 'auto' || overflow === 'scroll') return parent;
    }
    return null;
}
