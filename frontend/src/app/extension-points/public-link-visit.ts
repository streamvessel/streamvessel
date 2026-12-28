import { Injectable } from '@angular/core';
import { BehaviorSubject, Observable, Subject } from 'rxjs';

/** What a public link's page is showing. `null` while nothing is open. */
export type PublicLinkView =
    | { kind: 'loading' | 'password' | 'file' | 'folder' }
    | { kind: 'failed'; reason: 'expired' | 'not_found' | 'other' };

/** Something a visitor did that shows the link was worth opening. */
export type PublicLinkEngagement = 'view' | 'download';

/**
 * The public link page's state, for whatever a build contributes there (`PUBLIC_LINK_PANELS`,
 * `TOPBAR_ITEMS`). The page publishes; nothing here decides what to show.
 */
@Injectable({ providedIn: 'root' })
export class PublicLinkVisit {
    private readonly view = new BehaviorSubject<PublicLinkView | null>(null);
    private readonly engaged = new Subject<PublicLinkEngagement>();

    readonly view$: Observable<PublicLinkView | null> = this.view.asObservable();
    readonly engaged$: Observable<PublicLinkEngagement> = this.engaged.asObservable();

    show(view: PublicLinkView | null): void {
        this.view.next(view);
    }

    engage(what: PublicLinkEngagement): void {
        this.engaged.next(what);
    }
}
