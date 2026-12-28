import { Injectable } from '@angular/core';
import { BehaviorSubject, distinctUntilChanged, Observable } from 'rxjs';
import { ServerConfigState } from './server-config';

/**
 * The one place the server's answer lives. It holds only the state, so readers and specs can inject
 * it without the loader's HTTP and storage. Until `ServerConfigLoader` writes, it reads `not-read`
 * (build flags alone).
 */
@Injectable({ providedIn: 'root' })
export class ServerConfigStateService {

    private readonly state$$ = new BehaviorSubject<ServerConfigState>({ kind: 'not-read' });

    readonly state$: Observable<ServerConfigState> = this.state$$.pipe(distinctUntilChanged(sameState));

    get state(): ServerConfigState {
        return this.state$$.value;
    }

    set(state: ServerConfigState): void {
        this.state$$.next(state);
    }
}

/** Each set builds a new object, so compare what it says: the same answer again changes nothing. */
export function sameState(a: ServerConfigState, b: ServerConfigState): boolean {
    if (a.kind !== 'config' || b.kind !== 'config') return a.kind === b.kind;
    return a.fresh === b.fresh && sameConfig(a, b);
}

/** The same answer, kept or fresh. */
export function sameConfig(a: ServerConfigState, b: ServerConfigState): boolean {
    return a.kind === 'config' && b.kind === 'config' && JSON.stringify(a.config) === JSON.stringify(b.config);
}
