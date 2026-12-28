import { Injectable } from '@angular/core';
import { Observable, Subject } from 'rxjs';

/** The analytics source of a dialog the menu opened, and the `source` query value that carries it. */
export const NEW_CONNECTION_FROM_MENU = 'app_menu';

/** "New connection…" asked for from outside the connections page, as the desktop menu does. */
@Injectable({ providedIn: 'root' })
export class NewConnectionRequests {
    private readonly asked = new Subject<void>();
    readonly asked$: Observable<void> = this.asked.asObservable();

    /** Whether a connections page is on screen to answer at once. */
    get answered(): boolean {
        return this.asked.observed;
    }

    ask(): void {
        this.asked.next();
    }
}
