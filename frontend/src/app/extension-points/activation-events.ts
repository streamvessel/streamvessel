import { Injectable } from '@angular/core';
import { Observable, Subject } from 'rxjs';

/**
 * Moments that show the app has started working for someone, for whatever wants
 * to react to them. The emitter has already persisted the fact, so a listener may
 * read it back from OnboardingStateService.
 */
export type ActivationEvent = 'first-bucket-listed';

@Injectable({ providedIn: 'root' })
export class ActivationEvents {
    private readonly subject = new Subject<ActivationEvent>();
    readonly events$: Observable<ActivationEvent> = this.subject.asObservable();

    emit(event: ActivationEvent): void {
        this.subject.next(event);
    }
}
