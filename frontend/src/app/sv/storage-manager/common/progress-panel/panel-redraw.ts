import { NgZone } from '@angular/core';

/** Often enough for a bar to move smoothly, rarely enough that a busy copy costs nothing. */
export const PANEL_REDRAW_MS = 250;

export interface RedrawClock {
    now(): number;
    frame(callback: () => void): number;
    cancelFrame(handle: number): void;
    timeout(callback: () => void, ms: number): ReturnType<typeof setTimeout>;
    clearTimeout(handle: ReturnType<typeof setTimeout>): void;
}

const BROWSER_CLOCK: RedrawClock = {
    now: () => performance.now(),
    frame: callback => requestAnimationFrame(() => callback()),
    cancelFrame: handle => cancelAnimationFrame(handle),
    timeout: (callback, ms) => setTimeout(callback, ms),
    clearTimeout: handle => clearTimeout(handle),
};

/**
 * Coalesces a progress panel's redraws: at most one every PANEL_REDRAW_MS, on an animation frame,
 * and always one after the last request, so the final reading is drawn.
 *
 * It runs outside the Angular zone, and `draw` is expected to refresh the panel's own view
 * (`ChangeDetectorRef.detectChanges`), never the application: a byte reading then costs the
 * panel's few dozen bindings and nothing else, where entering the zone would check every
 * component on the page, the explorer's rows included. An animation frame is not delivered to a
 * hidden tab, so a copy running in the background draws nothing until the tab is shown.
 */
export class PanelRedraw {
    private frameHandle: number | null = null;
    private timer: ReturnType<typeof setTimeout> | null = null;
    private lastDrawAt = -Infinity;
    private stopped = false;

    constructor(private readonly zone: NgZone,
                private readonly draw: () => void,
                private readonly clock: RedrawClock = BROWSER_CLOCK) {
    }

    /** Asks for a redraw. Any number of calls before it happens make one. */
    request(): void {
        if (this.stopped || this.frameHandle !== null || this.timer !== null) {
            return;
        }
        this.zone.runOutsideAngular(() => {
            const wait = this.lastDrawAt + PANEL_REDRAW_MS - this.clock.now();
            if (wait > 0) {
                this.timer = this.clock.timeout(() => {
                    this.timer = null;
                    this.onFrame();
                }, wait);
            } else {
                this.onFrame();
            }
        });
    }

    /** Stops for good: a redraw already asked for is dropped. */
    stop(): void {
        this.stopped = true;
        if (this.frameHandle !== null) {
            this.clock.cancelFrame(this.frameHandle);
            this.frameHandle = null;
        }
        if (this.timer !== null) {
            this.clock.clearTimeout(this.timer);
            this.timer = null;
        }
    }

    private onFrame(): void {
        this.frameHandle = this.clock.frame(() => {
            this.frameHandle = null;
            if (this.stopped) {
                return;
            }
            this.lastDrawAt = this.clock.now();
            this.draw();
        });
    }
}
