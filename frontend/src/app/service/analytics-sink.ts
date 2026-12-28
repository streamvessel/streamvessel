import { Injectable } from '@angular/core';

/**
 * Where `AnalyticsService` sends its events. This default sends nothing; `CloudModule`
 * binds the sink the hosted service reports to. A replacement `implements` this class
 * rather than extending it, so a method it misses is a build error, not a silent no-op.
 */
@Injectable({ providedIn: 'root' })
export class AnalyticsSink {
    /**
     * Must get the event out even when it is called as the page unloads (`welcome_left` is
     * sent from `pagehide`): `navigator.sendBeacon` or `fetch` with `keepalive`, never a
     * request the unload cancels. ng-ga4's default `beacon` transport does this.
     */
    trackEvent(name: string, params?: Record<string, unknown>): void {
        // Deliberately empty.
    }
}
