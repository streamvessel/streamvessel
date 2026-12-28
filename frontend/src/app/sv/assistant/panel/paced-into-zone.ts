import { NgZone } from '@angular/core';
import { MonoTypeOperatorFunction, Observable } from 'rxjs';

/** How often streamed text may enter the Angular zone, as the progress panels redraw. */
export const ASSISTANT_PACE_MS = 250;

/**
 * Inside the zone each server-sent event (a few characters) is a whole-page change detection pass;
 * held out here, a second of streaming costs four. The end and a failure go in at once.
 */
export function pacedIntoZone<T>(
    zone: NgZone,
    merge: (held: T[]) => T[] = held => held,
    paceMs = ASSISTANT_PACE_MS,
): MonoTypeOperatorFunction<T> {
    return source => new Observable<T>(subscriber => {
        let held: T[] = [];
        let timer: ReturnType<typeof setTimeout> | null = null;
        let lastHandIn = -Infinity;

        const handIn = (last?: () => void) => {
            if (timer !== null) {
                clearTimeout(timer);
                timer = null;
            }
            const batch = held.length ? merge(held) : [];
            held = [];
            lastHandIn = performance.now();
            zone.run(() => {
                batch.forEach(value => subscriber.next(value));
                last?.();
            });
        };

        const subscription = zone.runOutsideAngular(() => source.subscribe({
            next: value => {
                held.push(value);
                if (timer === null) {
                    const wait = Math.max(0, lastHandIn + paceMs - performance.now());
                    timer = setTimeout(() => handIn(), wait);
                }
            },
            error: error => handIn(() => subscriber.error(error)),
            complete: () => handIn(() => subscriber.complete()),
        }));

        return () => {
            if (timer !== null) clearTimeout(timer);
            subscription.unsubscribe();
        };
    });
}
