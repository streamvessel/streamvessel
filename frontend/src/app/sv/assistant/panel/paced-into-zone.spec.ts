import { NgZone } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Observable, Subject } from 'rxjs';
import { pacedIntoZone } from './paced-into-zone';

describe('pacedIntoZone', () => {
    let zone: NgZone;

    beforeEach(() => {
        zone = TestBed.inject(NgZone);
    });

    const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
    const sum = (held: number[]) => [held.reduce((a, b) => a + b, 0)];

    it('subscribes the source outside the zone', () => {
        let subscribedInZone: boolean | null = null;
        const source = new Observable<number>(() => { subscribedInZone = NgZone.isInAngularZone(); });
        zone.run(() => source.pipe(pacedIntoZone(zone)).subscribe());
        expect(subscribedInZone).toBe(false);
    });

    it('hands values in inside the zone, folded, at most once per pace', async () => {
        const source = new Subject<number>();
        const seen: { value: number; inZone: boolean }[] = [];
        zone.run(() => source.pipe(pacedIntoZone(zone, sum, 100))
            .subscribe(value => seen.push({ value, inZone: NgZone.isInAngularZone() })));

        zone.runOutsideAngular(() => { source.next(1); source.next(2); });
        await wait(10);
        expect(seen).toEqual([{ value: 3, inZone: true }]);

        zone.runOutsideAngular(() => { source.next(4); source.next(5); });
        await wait(30);
        expect(seen.length).toBe(1);
        await wait(110);
        expect(seen).toEqual([{ value: 3, inZone: true }, { value: 9, inZone: true }]);
    });

    it('hands in what is held before the end, at once', async () => {
        const source = new Subject<string>();
        const seen: string[] = [];
        source.pipe(pacedIntoZone(zone, held => held, 1000)).subscribe({
            next: v => seen.push(v),
            complete: () => seen.push('end'),
        });
        source.next('a');
        await wait(5);
        source.next('b');
        source.complete();
        expect(seen).toEqual(['a', 'b', 'end']);
    });

    it('hands in what is held before a failure', async () => {
        const source = new Subject<string>();
        const seen: string[] = [];
        source.pipe(pacedIntoZone(zone, held => held, 1000)).subscribe({
            next: v => seen.push(v),
            error: (e: Error) => seen.push(e.message),
        });
        source.next('a');
        await wait(5);
        source.next('b');
        source.error(new Error('gone'));
        expect(seen).toEqual(['a', 'b', 'gone']);
    });

    it('drops what is held when unsubscribed', async () => {
        const source = new Subject<string>();
        const seen: string[] = [];
        const subscription = source.pipe(pacedIntoZone(zone, held => held, 50)).subscribe(v => seen.push(v));
        source.next('a');
        await wait(5);
        source.next('b');
        subscription.unsubscribe();
        await wait(80);
        expect(seen).toEqual(['a']);
        expect(source.observed).toBe(false);
    });
});
