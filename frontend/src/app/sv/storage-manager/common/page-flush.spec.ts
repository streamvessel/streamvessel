import { NgZone } from '@angular/core';
import { fakeAsync, tick } from '@angular/core/testing';
import { PageFlush } from './page-flush';

describe('PageFlush', () => {
    let zone: NgZone;
    let page: PageFlush;
    let entries: number;

    beforeEach(() => {
        zone = new NgZone({ enableLongStackTrace: false });
        page = new PageFlush(zone, 500);
        entries = 0;
        zone.onUnstable.subscribe(() => entries++);
    });

    it('keeps work until it is drawn, then draws it all, in order, in one entry to the zone', () => {
        const seen: string[] = [];
        zone.runOutsideAngular(() => {
            page.later(() => seen.push(`a:${NgZone.isInAngularZone()}`));
            page.later(() => seen.push(`b:${NgZone.isInAngularZone()}`));
        });

        expect(seen).toEqual([]);
        zone.runOutsideAngular(() => page.now());

        expect(seen).toEqual(['a:true', 'b:true']);
        expect(entries).toBe(1);
    });

    it('draws the first change on the next turn, and the rest no sooner than the delay after it', fakeAsync(() => {
        const seen: string[] = [];
        zone.runOutsideAngular(() => page.later(() => seen.push('a')));
        expect(seen).toEqual([]);
        tick(0);
        expect(seen).toEqual(['a']);

        tick(100);
        zone.runOutsideAngular(() => {
            page.later(() => seen.push('b'));
            page.later(() => seen.push('c'));
        });
        tick(399);
        expect(seen).toEqual(['a']);
        tick(1);
        expect(seen).toEqual(['a', 'b', 'c']);
        expect(entries).toBe(2);
    }));

    it('enters the zone for nothing when nothing is kept', () => {
        zone.runOutsideAngular(() => page.now());

        expect(entries).toBe(0);
    });

    it('draws in the same pass what a step keeps while it is drawn', () => {
        const seen: string[] = [];
        page.later(() => {
            seen.push('a');
            page.later(() => seen.push('b'));
        });

        zone.runOutsideAngular(() => page.now());

        expect(seen).toEqual(['a', 'b']);
        expect(entries).toBe(1);
    });

    it('logs a step that throws and runs the rest', () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const seen: string[] = [];
        page.later(() => { throw new Error('no'); });
        page.later(() => seen.push('b'));

        page.now();

        expect(seen).toEqual(['b']);
        expect(console.error).toHaveBeenCalled();
    });
});
