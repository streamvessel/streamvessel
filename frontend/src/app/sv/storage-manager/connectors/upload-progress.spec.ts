import { NgZone } from '@angular/core';
import { fakeAsync, tick } from '@angular/core/testing';
import { Observable, Subject } from 'rxjs';
import { relayUploadOutsideZone, throttleUploadProgress, UPLOAD_PROGRESS_THROTTLE_MS } from './upload-progress';
import { UploadProgressEvent } from '../file-actions/file-upload/file-upload-processor/UploadProgressData';

const reading = (loaded: number): UploadProgressEvent => ({ status: 'uploading', loaded, total: 10, uploadingFile: null } as any);
const completed: UploadProgressEvent = { status: 'completed', uploadingFile: null } as any;

describe('throttleUploadProgress', () => {

    it('lets the first reading through at once and the latest at the end of the window', fakeAsync(() => {
        const source = new Subject<UploadProgressEvent>();
        const seen: number[] = [];
        source.pipe(throttleUploadProgress()).subscribe(event => seen.push(event.loaded));

        [1, 2, 3].forEach(loaded => source.next(reading(loaded)));
        expect(seen).toEqual([1]);

        tick(UPLOAD_PROGRESS_THROTTLE_MS);
        expect(seen).toEqual([1, 3]);
        source.complete();
    }));

    // A reading that lands after the outcome puts a finished row back in flight.
    it('passes an outcome at once and drops the reading waiting behind it', fakeAsync(() => {
        const source = new Subject<UploadProgressEvent>();
        const seen: string[] = [];
        source.pipe(throttleUploadProgress()).subscribe(event => seen.push(`${event.status}:${event.loaded ?? ''}`));

        source.next(reading(1));
        source.next(reading(2));
        source.next(completed);
        tick(UPLOAD_PROGRESS_THROTTLE_MS * 2);

        expect(seen).toEqual(['uploading:1', 'completed:']);
    }));

    it('tears the source down when unsubscribed', () => {
        let tornDown = false;
        const source = new Observable<UploadProgressEvent>(() => () => tornDown = true);

        source.pipe(throttleUploadProgress()).subscribe().unsubscribe();

        expect(tornDown).toBe(true);
    });
});

describe('relayUploadOutsideZone', () => {
    // A reading stays outside: the upload panel redraws on it by itself, and entering the zone
    // would check the whole page. The outcome comes in, as a plain subscription would see it.
    it('runs the upload outside the Angular zone, reports readings there and delivers only the outcome, inside', () => {
        const zone = new NgZone({ enableLongStackTrace: false });
        let subscribedInZone: boolean | null = null;
        const seen: string[] = [];
        const source = new Observable<UploadProgressEvent>(subscriber => {
            subscribedInZone = NgZone.isInAngularZone();
            subscriber.next(reading(1));
            subscriber.next(completed);
            subscriber.complete();
        });

        zone.run(() => source.pipe(relayUploadOutsideZone(zone, () => seen.push(`reading:${NgZone.isInAngularZone()}`))).subscribe({
            next: event => seen.push(`${event.status}:${NgZone.isInAngularZone()}`),
            complete: () => seen.push(`complete:${NgZone.isInAngularZone()}`),
        }));

        expect(subscribedInZone).toBe(false);
        expect(seen).toEqual(['reading:false', 'completed:true', 'complete:true']);
    });
});
