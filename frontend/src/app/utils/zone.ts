import { NgZone } from '@angular/core';
import { MonoTypeOperatorFunction, Observable, Observer } from 'rxjs';

type Crossing = (work: () => void) => void;

/** An observer that hands every notification across `into` before the subscriber sees it. */
function crossing<T>(into: Crossing, subscriber: Observer<T>): Observer<T> {
    return {
        next: value => into(() => subscriber.next(value)),
        error: error => into(() => subscriber.error(error)),
        complete: () => into(() => subscriber.complete()),
    };
}

function delivering<T>(zone: NgZone, subscriber: Observer<T>): Observer<T> {
    return crossing(work => zone.run(work), subscriber);
}

/**
 * Runs the source outside the Angular zone and delivers what it emits inside it.
 *
 * Zone.js answers every task it sees with a whole-application change detection pass. A
 * relay that pumps an object's bytes through JavaScript is thousands of such tasks — one
 * per network chunk the SDK reads, one per progress event a part PUT raises — and each
 * pass walks every pane and row on screen, so the tab stops answering for the length of
 * the copy. Subscribing outside the zone hides those tasks from it; delivering inside
 * keeps the result, the failure and the completion visible to change detection, exactly
 * as a plain subscription would.
 *
 * Wrap the byte pump and nothing above it: a third-party sign-in further up the chain wants
 * the zone (`callInsideZone`). Callbacks the source invokes on its own — a progress reporter —
 * run outside it too, so whatever redraws on one enters the zone
 * itself, with `insideZone` on its own stream, and only as often as it means to redraw.
 */
export function outsideZone<T>(zone: NgZone): MonoTypeOperatorFunction<T> {
    return source => new Observable<T>(subscriber =>
        zone.runOutsideAngular(() => source.subscribe(delivering(zone, subscriber))));
}

/**
 * `outsideZone` for an operation whose caller may itself run outside the zone, as the upload and
 * copy queues do: the outcome goes to the zone the caller subscribed from, so a caller out there
 * gets it without a change detection pass.
 */
export function outsideZoneToSubscriber<T>(zone: NgZone): MonoTypeOperatorFunction<T> {
    return source => new Observable<T>(subscriber => zone.runOutsideAngular(() => source.subscribe(subscriber)))
        .pipe(inSubscribersZone(zone));
}

/** Delivers the source's notifications inside the Angular zone, wherever they were raised. */
export function insideZone<T>(zone: NgZone): MonoTypeOperatorFunction<T> {
    return source => new Observable<T>(subscriber => source.subscribe(delivering(zone, subscriber)));
}

/**
 * Subscribes the source inside the Angular zone and hands what it emits back to wherever it
 * was subscribed from.
 *
 * The mirror of `outsideZone`, for what a chain running outside the zone still owes it: a call
 * that may draw, such as a third-party sign-in (Drive's token). A backend call needs no zone:
 * the interceptors enter it for a 401. Handing the result back outside keeps the chain that
 * made the call where it was; a subscriber already inside the zone gets it there.
 */
export function callInsideZone<T>(zone: NgZone): MonoTypeOperatorFunction<T> {
    return source => new Observable<T>(subscriber => {
        const back: Crossing = NgZone.isInAngularZone()
            ? work => zone.run(work)
            : work => zone.runOutsideAngular(work);
        return zone.run(() => source.subscribe(crossing(back, subscriber)));
    });
}

/**
 * Delivers the source's notifications in the zone the subscriber subscribed from, as zone.js does
 * for a browser event: inside the Angular zone for a subscriber there, as raised for one outside it.
 *
 * For what a host raises, which zone.js does not patch: a `chrome.*` event or a callback the desktop
 * preload hands across `contextBridge` arrives in the root zone, where what it changes is not drawn.
 * Place it after the stream's filters: each entry from outside is a whole-app change detection pass.
 */
export function inSubscribersZone<T>(zone: NgZone): MonoTypeOperatorFunction<T> {
    return source => new Observable<T>(subscriber => NgZone.isInAngularZone()
        ? source.subscribe(delivering(zone, subscriber))
        : source.subscribe(subscriber));
}
