import { HttpContext, HttpContextToken } from '@angular/common/http';

/**
 * Set on requests that must never be retried automatically. Uploads carry it: a
 * silent re-send of a multi-GB body with a progress bar snapping back to 0 reads as
 * a hang, and the progress dialog offers an explicit "Retry failed" instead.
 */
export const SKIP_RETRY = new HttpContextToken<boolean>(() => false);

/** A retry here re-spends a one-shot code, or re-sends a rate-limited email. */
export function noRetry(): { context: HttpContext } {
    return { context: new HttpContext().set(SKIP_RETRY, true) };
}

/** A request the server answers by calling Zoom or Webex: a retry within seconds meets the same 429. */
export const RECORDINGS_PROVIDER = new HttpContextToken<boolean>(() => false);

/**
 * Set on a request whose caller answers a 401 itself: `NotAuthorizedInterceptor` leaves the
 * sign-in to it. `/open` does, so it can tell a sign-in that came back still refused from a first
 * one, and stop rather than send the user round again.
 */
export const HANDLES_UNAUTHORIZED = new HttpContextToken<boolean>(() => false);
