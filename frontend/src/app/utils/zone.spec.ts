import { NgZone } from '@angular/core';
import { Observable, Subject } from 'rxjs';
import { callInsideZone, insideZone, outsideZone, outsideZoneToSubscriber } from './zone';

describe('outsideZone', () => {
    let zone: NgZone;

    beforeEach(() => { zone = new NgZone({ enableLongStackTrace: false }); });

    it('subscribes to the source outside the Angular zone', () => {
        let subscribedInZone: boolean | null = null;
        const source = new Observable<void>(subscriber => {
            subscribedInZone = NgZone.isInAngularZone();
            subscriber.complete();
        });

        zone.run(() => source.pipe(outsideZone(zone)).subscribe());

        expect(subscribedInZone).toBe(false);
    });

    it('delivers next, error and complete inside the Angular zone', () => {
        const values = new Subject<number>();
        const failing = new Subject<number>();
        const seen: string[] = [];
        const record = (label: string) => () => seen.push(`${label}:${NgZone.isInAngularZone()}`);
        zone.run(() => {
            values.pipe(outsideZone(zone)).subscribe({ next: record('next'), complete: record('complete') });
            failing.pipe(outsideZone(zone)).subscribe({ error: record('error') });
        });

        zone.runOutsideAngular(() => {
            values.next(1);
            values.complete();
            failing.error(new Error('no'));
        });

        expect(seen).toEqual(['next:true', 'complete:true', 'error:true']);
    });

    it('passes the value and the error through unchanged', () => {
        const values = new Subject<number>();
        const failing = new Subject<number>();
        const failure = new Error('no');
        let value: number | null = null;
        let error: unknown = null;
        values.pipe(outsideZone(zone)).subscribe(v => value = v);
        failing.pipe(outsideZone(zone)).subscribe({ error: e => error = e });

        values.next(7);
        failing.error(failure);

        expect(value).toBe(7);
        expect(error).toBe(failure);
    });

    // A cancelled transfer must reach the request in flight, so the teardown has to run.
    it('tears the source down when unsubscribed', () => {
        let tornDown = false;
        const source = new Observable<void>(() => () => tornDown = true);

        source.pipe(outsideZone(zone)).subscribe().unsubscribe();

        expect(tornDown).toBe(true);
    });
});

describe('outsideZoneToSubscriber', () => {
    let zone: NgZone;

    beforeEach(() => { zone = new NgZone({ enableLongStackTrace: false }); });

    function deliveredZones(subscribe: (work: () => void) => void): string[] {
        const values = new Subject<number>();
        const failing = new Subject<number>();
        const seen: string[] = [];
        const record = (label: string) => () => seen.push(`${label}:${NgZone.isInAngularZone()}`);
        subscribe(() => {
            values.pipe(outsideZoneToSubscriber(zone)).subscribe({ next: record('next'), complete: record('complete') });
            failing.pipe(outsideZoneToSubscriber(zone)).subscribe({ error: record('error') });
        });
        zone.runOutsideAngular(() => {
            values.next(1);
            values.complete();
            failing.error(new Error('no'));
        });
        return seen;
    }

    it('subscribes to the source outside the Angular zone, from either side', () => {
        const subscribedInZone: boolean[] = [];
        const source = new Observable<void>(subscriber => {
            subscribedInZone.push(NgZone.isInAngularZone());
            subscriber.complete();
        });

        zone.run(() => source.pipe(outsideZoneToSubscriber(zone)).subscribe());
        zone.runOutsideAngular(() => source.pipe(outsideZoneToSubscriber(zone)).subscribe());

        expect(subscribedInZone).toEqual([false, false]);
    });

    it('delivers inside the zone to a subscriber there, as outsideZone does', () => {
        expect(deliveredZones(work => zone.run(work))).toEqual(['next:true', 'complete:true', 'error:true']);
    });

    // The upload queue subscribes from out there; an entry per outcome is a pass per file.
    it('delivers outside the zone to a subscriber there, without entering it', () => {
        let entries = 0;
        zone.onUnstable.subscribe(() => entries++);

        expect(deliveredZones(work => zone.runOutsideAngular(work))).toEqual(['next:false', 'complete:false', 'error:false']);
        expect(entries).toBe(0);
    });

    it('tears the source down when unsubscribed', () => {
        let tornDown = false;
        const source = new Observable<void>(() => () => tornDown = true);

        zone.runOutsideAngular(() => source.pipe(outsideZoneToSubscriber(zone)).subscribe()).unsubscribe();

        expect(tornDown).toBe(true);
    });
});

describe('callInsideZone', () => {
    let zone: NgZone;

    beforeEach(() => { zone = new NgZone({ enableLongStackTrace: false }); });

    // The device write that asks for a part runs outside the zone; the backend read it asks
    // for is made inside, and its bytes come back out to the write.
    it('subscribes inside the Angular zone and hands the result back outside, when asked from outside', () => {
        let subscribedInZone: boolean | null = null;
        const seen: string[] = [];
        const source = new Observable<number>(subscriber => {
            subscribedInZone = NgZone.isInAngularZone();
            subscriber.next(1);
            subscriber.complete();
        });

        zone.runOutsideAngular(() => source.pipe(callInsideZone(zone)).subscribe({
            next: () => seen.push(`next:${NgZone.isInAngularZone()}`),
            complete: () => seen.push(`complete:${NgZone.isInAngularZone()}`),
        }));

        expect(subscribedInZone).toBe(true);
        expect(seen).toEqual(['next:false', 'complete:false']);
    });

    it('keeps a subscriber that was already inside the zone there', () => {
        const values = new Subject<number>();
        const seen: boolean[] = [];
        zone.run(() => values.pipe(callInsideZone(zone)).subscribe({
            next: () => seen.push(NgZone.isInAngularZone()),
            error: () => seen.push(NgZone.isInAngularZone()),
        }));

        zone.runOutsideAngular(() => {
            values.next(1);
            values.error(new Error('no'));
        });

        expect(seen).toEqual([true, true]);
    });

    it('tears the source down when unsubscribed', () => {
        let tornDown = false;
        const source = new Observable<void>(() => () => tornDown = true);

        source.pipe(callInsideZone(zone)).subscribe().unsubscribe();

        expect(tornDown).toBe(true);
    });
});

describe('insideZone', () => {
    it('delivers inside the Angular zone what was raised outside it', () => {
        const zone = new NgZone({ enableLongStackTrace: false });
        const values = new Subject<number>();
        const seen: boolean[] = [];
        values.pipe(insideZone(zone)).subscribe({
            next: () => seen.push(NgZone.isInAngularZone()),
            complete: () => seen.push(NgZone.isInAngularZone()),
        });

        zone.runOutsideAngular(() => {
            values.next(1);
            values.complete();
        });

        expect(seen).toEqual([true, true]);
    });
});
