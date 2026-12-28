import { AfterViewInit, Directive, ElementRef } from '@angular/core';

/** Takes the host's focusable controls out of the Tab order; a click still reaches them. */
@Directive({
    selector: '[appSkipTab]',
    standalone: false,
})
export class SkipTabDirective implements AfterViewInit {
    constructor(private el: ElementRef<HTMLElement>) {}

    ngAfterViewInit(): void {
        this.el.nativeElement
            .querySelectorAll<HTMLElement>('input, button, a[href], [tabindex]')
            .forEach(el => el.tabIndex = -1);
    }
}
