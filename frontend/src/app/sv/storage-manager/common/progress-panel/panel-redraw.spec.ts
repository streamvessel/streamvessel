import { NgZone } from '@angular/core';
import { PANEL_REDRAW_MS, PanelRedraw, RedrawClock } from './panel-redraw';

describe('PanelRedraw', () => {
    let at: number;
    let frames: (() => void)[];
    let timers: {
        run: () => void;
        due: number;
    }[];
    let draws: number;
    let redraw: PanelRedraw;

    const clock: RedrawClock = {
        now: () => at,
        frame: callback => frames.push(callback),
        cancelFrame: () => frames = [],
        timeout: (callback, ms) => {
            timers.push({ run: callback, due: at + ms });
            return 0 as unknown as ReturnType<typeof setTimeout>;
        },
        clearTimeout: () => timers = [],
    };
    const runFrames = () => frames.splice(0).forEach(run => run());
    const advance = (ms: number) => {
        at += ms;
        timers.filter(t => t.due <= at).forEach(t => {
            timers.splice(timers.indexOf(t), 1);
            t.run();
        });
    };

    beforeEach(() => {
        at = 10_000;
        frames = [];
        timers = [];
        draws = 0;
        redraw = new PanelRedraw(new NgZone({ enableLongStackTrace: false }), () => draws++, clock);
    });

    it('draws once on the next frame, however many times it was asked', () => {
        redraw.request();
        redraw.request();
        redraw.request();
        runFrames();

        expect(draws).toBe(1);
    });

    it('waits out the interval after a draw, then draws the latest state once', () => {
        redraw.request();
        runFrames();
        redraw.request();
        redraw.request();
        runFrames();
        expect(draws).toBe(1);

        advance(PANEL_REDRAW_MS);
        runFrames();

        expect(draws).toBe(2);
    });

    it('draws nothing once stopped', () => {
        redraw.request();
        redraw.stop();
        runFrames();
        redraw.request();
        runFrames();

        expect(draws).toBe(0);
    });

    it('asks outside the Angular zone', () => {
        const zone = new NgZone({ enableLongStackTrace: false });
        let inZone: boolean | null = null;
        redraw = new PanelRedraw(zone, () => draws++, {
            ...clock,
            frame: callback => {
                inZone = NgZone.isInAngularZone();
                return frames.push(callback);
            },
        });

        zone.run(() => redraw.request());

        expect(inZone).toBe(false);
    });
});
