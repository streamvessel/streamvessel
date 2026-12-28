import { Injectable } from '@angular/core';
import { animationFrameScheduler, auditTime, BehaviorSubject, distinctUntilChanged, map, Observable } from 'rxjs';

export const GAP_PX = 12;

/** The height the panels take up from the bottom of the window, for the toasts to sit
 *  above them (styles.scss). A CSS variable rather than an injectable, because the
 *  toasts belong to the app shell, which must not import this lazy feature. */
export const PANEL_STACK_VAR = '--sv-background-panels';

/**
 * Stops the upload and transfer panels stacking on top of each other. Heights are
 * reported, not assumed: both panels are content-sized and resizable.
 */
@Injectable({ providedIn: 'root' })
export class BackgroundPanelSlotsService {

    private readonly heights = new BehaviorSubject<Map<number, number>>(new Map());

    constructor() {
        // The whole stack is the offset of a slot above every panel. At most one write a
        // frame: a resize reports on every frame of the drag, and each write restyles the page.
        this.offsetFor(Number.POSITIVE_INFINITY).pipe(
            auditTime(0, animationFrameScheduler),
        ).subscribe(stack => document.documentElement.style.setProperty(PANEL_STACK_VAR, `${stack}px`));
    }

    claim(): number {
        const taken = this.heights.value;
        let slot = 0;
        while (taken.has(slot)) {
            slot++;
        }
        this.heights.next(new Map(taken).set(slot, 0));
        return slot;
    }

    report(slot: number, height: number): void {
        const current = this.heights.value;
        // A ResizeObserver can fire after release(); resurrecting the slot would
        // inflate every offset above it.
        if (!current.has(slot) || current.get(slot) === height) {
            return;
        }
        this.heights.next(new Map(current).set(slot, height));
    }

    release(slot: number): void {
        const next = new Map(this.heights.value);
        if (next.delete(slot)) {
            this.heights.next(next);
        }
    }

    offsetFor(slot: number): Observable<number> {
        return this.heights.pipe(
            map(heights => [...heights.entries()]
                .filter(([other]) => other < slot)
                .reduce((sum, [, height]) => sum + height + GAP_PX, 0)),
            distinctUntilChanged(),
        );
    }
}
