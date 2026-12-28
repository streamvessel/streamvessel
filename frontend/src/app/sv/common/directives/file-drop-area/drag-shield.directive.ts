import { Directive, ElementRef, NgZone, OnDestroy, OnInit } from '@angular/core';

const DRAG_EVENTS = ['dragenter', 'dragover', 'dragleave'] as const;

/**
 * Stops dragenter/dragover/dragleave in the capture phase, outside the zone, unless they are aimed
 * inside an `appFileDropArea`, which handles them outside the zone itself.
 *
 * p-tree binds those three in the zone on every node's content div, so a drag over a node's toggler
 * or indent ran a change-detection pass per dragover. With `droppableNodes` off they never claim a
 * drop, so stopping them changes nothing else; a tree that turns it on cannot carry this directive.
 * The capture phase is the only one where the host hears an event before p-tree's listeners below
 * it, and Renderer2.listen cannot register one, hence addEventListener.
 */
@Directive({
    selector: '[appDragShield]',
    standalone: true
})
export class DragShieldDirective implements OnInit, OnDestroy {

    private readonly stop = (event: Event) => {
        // Firefox can aim a drag at the Text node under the pointer, which has no closest().
        const target = event.target instanceof Element ? event.target : (event.target as Node | null)?.parentElement;
        if (!target?.closest('[appFileDropArea]')) {
            event.stopPropagation();
        }
    };

    constructor(private el: ElementRef<HTMLElement>, private zone: NgZone) {
    }

    ngOnInit(): void {
        this.zone.runOutsideAngular(() =>
            DRAG_EVENTS.forEach(type => this.el.nativeElement.addEventListener(type, this.stop, true)));
    }

    ngOnDestroy(): void {
        DRAG_EVENTS.forEach(type => this.el.nativeElement.removeEventListener(type, this.stop, true));
    }
}
