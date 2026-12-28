import { Inject, Injectable, InjectionToken } from '@angular/core';
import { HttpErrorResponse, HttpEvent, HttpHandler, HttpInterceptor, HttpRequest } from '@angular/common/http';
import { defer, Observable, timer } from 'rxjs';
import { catchError, retry } from "rxjs/operators";
import { RECORDINGS_PROVIDER, SKIP_RETRY } from './http-context-tokens';
import { NO_ANSWER_CODES } from '../service/no-answer-codes';
import { backendErrorCode } from '../service/backend-error-code';
import { readableErrorBody } from './readable-error-body';

const MAX_RETRIES = 5;
/** About 3 s of backoff, so a provider's own answer reaches the user soon. */
const MAX_PROVIDER_RETRIES = 2;
const BASE_DELAY_MS = 1000;
/** Most a request's Retry-After waits may add up to; past it, fail rather than hold a spinner. */
export const MAX_RETRY_AFTER_MS = 60_000;

/** The randomness and clock retries are timed by, so specs can fix them. */
export interface RetryTiming {
    random(): number;
    now(): number;
}

export const RETRY_TIMING = new InjectionToken<RetryTiming>('RETRY_TIMING', {
    providedIn: 'root',
    factory: () => ({ random: () => Math.random(), now: () => Date.now() }),
});

/**
 * A 4xx other than 429, or a 501: the same request would be refused again. A 501 is a server
 * that does not implement the request (an older backend without a route), which no wait
 * changes; its callers fall back or say so at once instead of after every backoff.
 */
export function refusedForGood(error: unknown): boolean {
    return error instanceof HttpErrorResponse
        && ((error.status >= 400 && error.status < 500 && error.status !== 429) || error.status === 501);
}

/** RFC 9110's IMF-fixdate, the one date form a server may send: `Sun, 06 Nov 1994 08:49:37 GMT`. */
const HTTP_DATE = /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/;

/**
 * A Retry-After's wait in ms: whole seconds or an IMF-fixdate, nothing else, since `Date.parse`
 * alone reads junk such as `1.5` as a date in 2001.
 */
export function retryAfterMs(error: HttpErrorResponse, now: number): number | undefined {
    const value = error.headers?.get('Retry-After')?.trim();
    if (!value) {
        return undefined;
    }
    if (/^\d+$/.test(value)) {
        return Number(value) * 1000;
    }
    if (HTTP_DATE.test(value)) {
        const at = Date.parse(value);
        return Number.isNaN(at) ? undefined : Math.max(at - now, 0);
    }
    return undefined;
}

/** How many retries a failure allows: none for a storage that never answered or a provider's 429. */
export function retryPolicy(error: HttpErrorResponse, recordingsProvider: boolean): number {
    // A federated connection with no keys yet: a 503 no wait changes. Its other
    // refusals are 403s and 409s, which `refusedForGood` never retries.
    if (backendErrorCode(error.error) === 'FederatedKeysUnavailable') {
        return 0;
    }
    if (error.status === 502 && NO_ANSWER_CODES.has(error.error?.fieldErrors?.[0]?.errorCode)) {
        return 0;
    }
    if (recordingsProvider) {
        return error.status === 429 ? 0 : MAX_PROVIDER_RETRIES;
    }
    return error.error?.provider ? MAX_PROVIDER_RETRIES : MAX_RETRIES;
}

@Injectable()
export class RetryInterceptor implements HttpInterceptor {

    constructor(@Inject(RETRY_TIMING) private readonly timing: RetryTiming) {
    }

    intercept(request: HttpRequest<unknown>, next: HttpHandler): Observable<HttpEvent<unknown>> {
        // A binary request's error body is read as JSON where it is JSON, so the code in it
        // decides the retry below, and reaches the caller, as on any other request.
        const handled = next.handle(request).pipe(catchError(readableErrorBody));
        if (request.context.get(SKIP_RETRY)) {
            return handled;
        }
        return defer(() => {
            let retryAfterWaitedMs = 0;
            return handled.pipe(
                retry({
                    count: MAX_RETRIES,
                    delay: (error: unknown, retryCount: number) => {
                        const delay = this.retryDelay(error, retryCount, request.context.get(RECORDINGS_PROVIDER),
                            retryAfterWaitedMs);
                        retryAfterWaitedMs += delay.retryAfter ? delay.ms : 0;
                        return timer(delay.ms);
                    },
                })
            );
        });
    }

    /** Throws the error when it is not to be retried. */
    private retryDelay(error: unknown, retryCount: number, recordingsProvider: boolean,
                       retryAfterWaitedMs: number): { ms: number; retryAfter: boolean } {
        // Not every failure is a response: a refusal thrown closer to the wire has no status,
        // and undefined >= 400 is false, so it would be sent again five times.
        if (!(error instanceof HttpErrorResponse)) {
            throw error;
        }

        if (refusedForGood(error)) {
            console.log(`Error ${error.status}, not retrying`);
            throw error;
        }

        if (retryCount > retryPolicy(error, recordingsProvider)) {
            throw error;
        }

        // Full jitter, so requests that failed together do not all come back together.
        const backoff = BASE_DELAY_MS * Math.pow(2, retryCount - 1); // retryCount starts at 1
        const jittered = Math.floor(this.timing.random() * backoff);
        const retryAfter = retryAfterMs(error, this.timing.now());
        // Jitter is the floor, so a Retry-After of 0 or a past date does not resynchronise retries.
        const delay = retryAfter === undefined ? jittered : Math.max(retryAfter, jittered);
        if (retryAfter !== undefined && retryAfterWaitedMs + delay > MAX_RETRY_AFTER_MS) {
            console.log(`Server error ${error.status} asks to wait ${retryAfter}ms, too long; not retrying`);
            throw error;
        }
        console.log(`Server error ${error.status}, retrying in ${delay}ms... (attempt ${retryCount})`);

        return { ms: delay, retryAfter: retryAfter !== undefined };
    }
}
