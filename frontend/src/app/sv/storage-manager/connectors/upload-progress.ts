import { NgZone } from '@angular/core';
import { asyncScheduler, filter, MonoTypeOperatorFunction, Observable, OperatorFunction, Subject, tap, throttleTime } from 'rxjs';
import { UploadProgressEvent } from '../file-actions/file-upload/file-upload-processor/UploadProgressData';
import { outsideZoneToSubscriber } from '../../../utils/zone';

/** How often a row's bytes are worth redrawing. */
export const UPLOAD_PROGRESS_THROTTLE_MS = 150;

/**
 * Lets an 'uploading' reading through at most once per UPLOAD_PROGRESS_THROTTLE_MS — the
 * first at once, the latest at the end of the window — and every other event at once. An
 * outcome drops the reading still waiting behind it, which would otherwise land after
 * 'completed' and put a finished row back in flight.
 */
export function throttleUploadProgress(): MonoTypeOperatorFunction<UploadProgressEvent> {
    return source => new Observable<UploadProgressEvent>(subscriber => {
        const readings = new Subject<UploadProgressEvent>();
        const reported = readings.pipe(
            throttleTime(UPLOAD_PROGRESS_THROTTLE_MS, asyncScheduler, { leading: true, trailing: true }),
        ).subscribe(event => subscriber.next(event));
        const upstream = source.subscribe({
            next: event => {
                if (event.status === 'uploading') {
                    readings.next(event);
                    return;
                }
                reported.unsubscribe();
                subscriber.next(event);
            },
            error: error => {
                reported.unsubscribe();
                subscriber.error(error);
            },
            complete: () => {
                reported.unsubscribe();
                subscriber.complete();
            },
        });
        return () => {
            upstream.unsubscribe();
            reported.unsubscribe();
        };
    });
}

/**
 * How far an upload has got: bytes sent so far, out of the file's size. Raised wherever the
 * bytes move, which for most connectors is outside the Angular zone, so whatever redraws on it
 * redraws itself (the progress panels' PanelRedraw) and never relies on the zone.
 */
export type UploadProgress = (loaded: number, total: number) => void;

/** What `Connector.upload` emits: the outcome alone. Readings go to its `UploadProgress`. */
export type UploadOutcome = UploadProgressEvent & { status: 'completed' | 'error' };

const isOutcome = (event: UploadProgressEvent): event is UploadOutcome =>
    event.status === 'completed' || event.status === 'error';

/**
 * Where a connector's own event stream meets the contract: its readings, thinned, go to
 * `onProgress` where they are raised, and only the outcome travels on.
 */
export function reportReadings(onProgress?: UploadProgress): OperatorFunction<UploadProgressEvent, UploadOutcome> {
    return source => source.pipe(
        throttleUploadProgress(),
        tap(event => {
            if (event.status === 'uploading') {
                onProgress?.(event.loaded ?? 0, event.total ?? 0);
            }
        }),
        filter(isOutcome),
    );
}

/**
 * Runs the upload outside the Angular zone, reports thinned readings out there, and delivers only
 * the outcome, in the subscriber's zone: each reading inside the zone would be a whole-page pass.
 */
export function relayUploadOutsideZone(zone: NgZone, onProgress?: UploadProgress): OperatorFunction<UploadProgressEvent, UploadOutcome> {
    return source => source.pipe(reportReadings(onProgress), outsideZoneToSubscriber(zone));
}
