import type { WelcomeLeaveReason } from '../../../service/analytics.service';

/**
 * How long the welcome page has been on screen, and each time it stops being. One leave is
 * reported per stretch on screen: closing a tab fires `pagehide` and then `visibilitychange`,
 * and only the first is the leave. Coming back on screen starts the next stretch.
 *
 * `visibleMs` counts only the time the document was visible, so a tab opened behind another
 * (an install from a Web Store visit opens one) counts nothing until someone looks at it.
 */
export class WelcomeVisit {

    /** `document.visibilityState` when the page started: a tab opened behind another says `hidden`. */
    private readonly openedVisible: DocumentVisibilityState;
    private visibleBefore = 0;
    private visibleSince: number | null;
    /** A leave was reported, and the page has not been back on screen since. */
    private left = false;
    private readonly listening = new AbortController();
    private seen?: { ms: number; then: () => void; timer?: ReturnType<typeof setTimeout> };

    constructor(private readonly doc: Document,
                private readonly onLeave: (reason: WelcomeLeaveReason, visibleMs: number,
                                           openedVisible: DocumentVisibilityState) => void,
                // Monotonic: a clock set back while the page is open must not shorten the visit.
                private readonly now: () => number = () => performance.now()) {
        this.openedVisible = doc.visibilityState;
        this.visibleSince = doc.visibilityState === 'visible' ? now() : null;
        const { signal } = this.listening;
        doc.addEventListener('visibilitychange', () => {
            if (doc.visibilityState === 'visible') {
                if (this.visibleSince === null) {
                    this.visibleSince = this.now();
                    this.armSeen();
                }
                this.left = false;
            } else {
                this.leave('hidden');
            }
        }, { signal });
        doc.defaultView?.addEventListener('pagehide', () => this.leave('closed'), { signal });
    }

    /** Calls `then` once the page has been on screen for `ms` in all, time behind other tabs not counted. */
    whenSeenFor(ms: number, then: () => void): void {
        this.seen = { ms, then };
        this.armSeen();
    }

    /** The page is going away inside the app. Reports `navigated` unless it had already left. */
    end(): void {
        this.leave('navigated');
        this.listening.abort();
    }

    private armSeen(): void {
        const seen = this.seen;
        if (!seen || this.visibleSince === null) {
            return;
        }
        clearTimeout(seen.timer);
        seen.timer = setTimeout(() => {
            this.seen = undefined;
            seen.then();
        }, Math.max(0, seen.ms - this.visibleMs()));
    }

    private visibleMs(): number {
        return this.visibleBefore + (this.visibleSince === null ? 0 : this.now() - this.visibleSince);
    }

    private leave(reason: WelcomeLeaveReason): void {
        clearTimeout(this.seen?.timer);
        const visibleMs = this.visibleMs();
        this.visibleBefore = visibleMs;
        this.visibleSince = null;
        if (this.left) {
            return;
        }
        this.left = true;
        this.onLeave(reason, visibleMs, this.openedVisible);
    }
}
