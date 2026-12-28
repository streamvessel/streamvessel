import { RedrawClock } from '../panel-redraw';

/** Frames and timers run only when the test says, so a test decides when the panel redraws. */
export class ManualClock implements RedrawClock {
    at = 0;
    private frames: (() => void)[] = [];
    private timers: (() => void)[] = [];

    now(): number {
        return this.at;
    }

    frame(callback: () => void): number {
        this.frames.push(callback);
        return this.frames.length;
    }

    cancelFrame(): void {
        this.frames = [];
    }

    timeout(callback: () => void): ReturnType<typeof setTimeout> {
        this.timers.push(callback);
        return 0 as unknown as ReturnType<typeof setTimeout>;
    }

    clearTimeout(): void {
        this.timers = [];
    }

    get pending(): number {
        return this.frames.length + this.timers.length;
    }

    /** Runs everything due, then waits out the throttle so the next request draws at once. */
    flush(): void {
        while (this.frames.length || this.timers.length) {
            this.timers.splice(0).forEach(run => run());
            this.frames.splice(0).forEach(run => run());
        }
        this.at += 1_000;
    }
}
