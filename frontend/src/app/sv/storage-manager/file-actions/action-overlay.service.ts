import { Injectable } from '@angular/core';
import { BehaviorSubject, Observable } from 'rxjs';

@Injectable()
export class ActionOverlayService {
    private readonly _openCount = new BehaviorSubject<number>(0);
    readonly openCount$: Observable<number> = this._openCount.asObservable();

    /** Current number of open action overlays (synchronous snapshot). */
    get count(): number {
        return this._openCount.value;
    }

    markOpen(): void {
        this._openCount.next(this._openCount.value + 1);
    }

    markClosed(): void {
        this._openCount.next(Math.max(0, this._openCount.value - 1));
    }
}
