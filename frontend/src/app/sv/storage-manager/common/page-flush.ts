import { Inject, Injectable, InjectionToken, NgZone } from '@angular/core';

/**
 * The least time between two drawings of what finished transfers change on the page (their rows in
 * the explorer, a toast). Each drawing is one change detection pass.
 */
export const PAGE_FLUSH_MS = new InjectionToken<number>('PAGE_FLUSH_MS', {
    providedIn: 'root',
    factory: () => 500,
});

/**
 * What the upload and copy queues change on the page, kept outside the Angular zone and drawn in
 * one pass: on the next turn when nothing was drawn for PAGE_FLUSH_MS, else once that much has
 * passed since the last drawing, or at once through `now()`. So the first file of a transfer shows
 * as it lands, and the rest at most twice a second. One queue for both keeps their order.
 *
 * Anything that removes from the explorer without going through here (a delete, a rename) calls
 * `now()` before it reports, or a row kept here could be shown after it was removed.
 */
@Injectable({ providedIn: 'root' })
export class PageFlush {
    private readonly work: (() => void)[] = [];
    private next = 0;
    private drawnAt = -Infinity;
    private timer: ReturnType<typeof setTimeout> | null = null;

    constructor(private readonly zone: NgZone, @Inject(PAGE_FLUSH_MS) private readonly delayMs: number) {
    }

    /** Keeps `step` for the next drawing, after everything kept before it. */
    later(step: () => void): void {
        this.work.push(step);
        if (this.timer === null) {
            const wait = Math.max(0, this.drawnAt + this.delayMs - Date.now());
            this.zone.runOutsideAngular(() => {
                this.timer = setTimeout(() => this.now(), wait);
            });
        }
    }

    /** Draws what is kept, in one entry to the zone. A step that throws is logged and the rest run. */
    now(): void {
        if (this.timer !== null) {
            clearTimeout(this.timer);
            this.timer = null;
        }
        if (this.work.length === 0) {
            return;
        }
        this.drawnAt = Date.now();
        this.zone.run(() => {
            // A step may keep more work, or draw it with now(); either way it runs in order, in this pass.
            while (this.next < this.work.length) {
                const step = this.work[this.next++];
                try {
                    step();
                } catch (err) {
                    console.error('Showing a transfer on the page failed', err);
                }
            }
            this.work.length = 0;
            this.next = 0;
        });
    }
}
