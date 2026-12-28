import { Injectable, NgZone, OnDestroy } from '@angular/core';
import { BehaviorSubject, Observable } from 'rxjs';

/** How long a move or a rename can be undone: nothing waits on it, so it can stay a while. */
export const UNDO_LIFE_MS = 8000;
/** How long a delete waits before it is sent ("a 5-second Undo"). */
export const DELETE_DELAY_MS = 5000;

export interface UndoOffer {
    /** What just happened, as the bar says it: "Moved 3 items to photos". */
    message: string;
    /** A second sentence after the message, as a delete that Show deleted can bring back says so. */
    note?: string;
    /** Puts it back. */
    undo: () => void;
    /**
     * What the action still owes once the offer ends without Undo -- a delete is only sent then.
     * It is never run when the page goes away first: a delete the user could still have undone
     * is not sent from a tab that is closing.
     */
    commit?: () => void | Promise<unknown>;
    lifeMs?: number;
}

/** The offer on screen, with how long it lasts, which the bar draws as the time left. */
export interface ActiveOffer extends UndoOffer {
    lifeMs: number;
}

/**
 * The one Undo on screen. A new offer settles the one before it -- runs its commit, so a delete
 * the user moved on from is sent, not dropped -- and takes its place.
 */
@Injectable()
export class UndoService implements OnDestroy {

    private readonly offerSubject = new BehaviorSubject<ActiveOffer | null>(null);
    readonly offer$: Observable<ActiveOffer | null> = this.offerSubject.asObservable();

    private timer: ReturnType<typeof setTimeout> | null = null;
    /** Commits sent and not yet finished: a delete the timer sent may still be on the wire. */
    private readonly inFlight = new Set<Promise<void>>();
    private readonly onPageHide = () => this.abandon();

    constructor(private zone: NgZone) {
        // pagehide, not beforeunload: it also fires when the page goes into the back/forward
        // cache, from which a restored page would otherwise resume the timer and send the delete.
        window.addEventListener('pagehide', this.onPageHide);
    }

    get current(): ActiveOffer | null {
        return this.offerSubject.value;
    }

    offer(offer: UndoOffer): void {
        // A move that finishes in the background must not cut short a delete's five seconds, nor
        // take the Undo the user may be reaching for: that one stays, and this one is not offered.
        if (this.current?.commit && !offer.commit) {
            return;
        }
        this.settle();
        const active: ActiveOffer = { ...offer, lifeMs: offer.lifeMs ?? UNDO_LIFE_MS };
        this.offerSubject.next(active);
        this.timer = setTimeout(() => this.zone.run(() => this.settle()), active.lifeMs);
    }

    /** Undo what is on offer. */
    undo(): void {
        const offer = this.take();
        offer?.undo();
    }

    /** End the offer now, as if its time had run out. */
    settle(): void {
        void this.runCommit(this.take());
    }

    /**
     * Before a new write: send what is held back, and resolve once it has gone, so a file written
     * where one is waiting to be deleted is not deleted after it lands. Null when nothing is held
     * back or still on its way, so a write with nothing to wait for keeps its own timing. An Undo on
     * offer for a move or a rename ends here too: what it would put back may be written over next.
     */
    flush(): Promise<void> | null {
        void this.runCommit(this.take());
        return this.inFlight.size ? Promise.all([...this.inFlight]).then(() => undefined) : null;
    }

    ngOnDestroy(): void {
        window.removeEventListener('pagehide', this.onPageHide);
        // The module going away is not the page going away: what is owed is still sent.
        this.settle();
    }

    /** The page is going: undo what has not been sent, so it never is. */
    private abandon(): void {
        if (this.current?.commit) {
            this.undo();
        }
    }

    /** A commit that fails must not take the next offer down with it; it reports its own failure. */
    private runCommit(offer: ActiveOffer | null): Promise<void> {
        if (!offer?.commit) {
            return Promise.resolve();
        }
        let sent: Promise<void>;
        try {
            sent = Promise.resolve(offer.commit()).then(() => undefined, () => undefined);
        } catch (err) {
            console.error('Sending what Undo held back failed', err);
            return Promise.resolve();
        }
        this.inFlight.add(sent);
        void sent.then(() => this.inFlight.delete(sent));
        return sent;
    }

    private take(): ActiveOffer | null {
        const offer = this.offerSubject.value;
        if (this.timer !== null) {
            clearTimeout(this.timer);
            this.timer = null;
        }
        if (offer) {
            this.offerSubject.next(null);
        }
        return offer;
    }
}
