import { NgZone } from '@angular/core';
import { Observable } from 'rxjs';
import { outsideZoneToSubscriber } from '../../../../../utils/zone';

/** An S3 client that answers every command with `send`; nothing consults its middleware. */
export function fakeS3Client(send: (command?: any, options?: any) => Promise<any>): any {
    return { middlewareStack: { add: () => {} }, send };
}

/** One of these is one ApplicationRef.tick() in a running application. */
export async function ticksDuring(zone: NgZone, work: () => Promise<unknown>): Promise<number> {
    let ticks = 0;
    const counting = zone.onMicrotaskEmpty.subscribe(() => ticks++);
    try {
        await zone.run(work);
    } finally {
        counting.unsubscribe();
    }
    return ticks;
}

/** The passes `work` costs when started from outside the zone, beyond ticksDuring's own entry. */
export async function ticksFromOutside(zone: NgZone, work: () => Promise<unknown>): Promise<number> {
    const idle = await ticksDuring(zone, () => zone.runOutsideAngular(() => Promise.resolve()));
    return await ticksDuring(zone, () => zone.runOutsideAngular(work)) - idle;
}

/** Answers `value()` once on a later turn, outside the zone, through the boundary a connector uses. */
export function answersLater<T>(zone: NgZone, value: () => T): Observable<T> {
    return new Observable<T>(subscriber => {
        const timer = setTimeout(() => {
            subscriber.next(value());
            subscriber.complete();
        });
        return () => clearTimeout(timer);
    }).pipe(outsideZoneToSubscriber(zone));
}
