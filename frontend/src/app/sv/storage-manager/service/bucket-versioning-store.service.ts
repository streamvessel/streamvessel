import { Injectable } from '@angular/core';
import { catchError, filter, map, Observable, of, shareReplay, startWith, Subject, switchMap } from 'rxjs';
import { ConnectionScope, StorageRef } from '../common/connection-scope';
import { ConnectorRegistry } from '../connectors/connector-registry.service';
import { DEFAULT_CONNECTOR } from '../connectors/connector-id';
import { BucketVersioningFacts, BucketVersioningStatus } from './dto/object-version';

/** A bucket's versioning, or `UNKNOWN` when the storage would not say (a refusal, a failure). */
export type KnownVersioning = BucketVersioningStatus | 'UNKNOWN';

/**
 * Whether Version history may be offered for a bucket in this state: unless it never kept versions
 * or cannot. An unknown state is offered, and the dialog's own list call then decides.
 */
export function historyMayExist(status: KnownVersioning | undefined): boolean {
    return status !== undefined && status !== 'NEVER_ON' && status !== 'NOT_SUPPORTED';
}

/** How long an unknown state is kept before the next ask reads it again. */
export const UNKNOWN_KEPT_MS = 30_000;

/**
 * How long a known state is kept before the next ask reads it again: versioning can be changed in
 * the provider's console, and a menu should not go on believing the old answer all session.
 */
export const KNOWN_KEPT_MS = 2 * 60_000;

/**
 * Each bucket's versioning, for the menus and the dialog to gate on. An answer is kept a while
 * (briefly when the read failed), so a template that peeks on every pass does not ask in a loop,
 * then asked again; until the new answer lands, `peek` keeps saying the old one. The dialog asks
 * afresh with `refresh`, since a restore's warning depends on it. Turning versioning on calls
 * `forget`.
 */
@Injectable({ providedIn: 'root' })
export class BucketVersioningStore {

    private readonly answers = new Map<string, Observable<KnownVersioning>>();
    private readonly known = new Map<string, KnownVersioning>();
    private readonly askAgainAt = new Map<string, number>();
    private readonly factAnswers = new Map<string, Observable<BucketVersioningFacts | null>>();
    private readonly knownFacts = new Map<string, BucketVersioningFacts | null>();
    /** The buckets `forget` dropped, for the views that keep watching one. */
    private readonly forgotten = new Subject<Pick<StorageRef, 'connectionId' | 'rootId'>>();

    constructor(private connectors: ConnectorRegistry) {
    }

    /** Emits the bucket's state once, asking the storage the first time. */
    status(scope: ConnectionScope): Observable<KnownVersioning> {
        const key = keyOf(scope);
        this.dropIfOld(key);
        let answer = this.answers.get(key);
        if (!answer) {
            const connector = this.connectors.for(scope);
            const read = (): Observable<KnownVersioning> => connector.readVersioning ? connector.readVersioning(scope) : of('UNKNOWN');
            // The facts carry the status, so a connector that reads them is asked once for both.
            const asked: Observable<KnownVersioning> = connector.readVersioningFacts
                ? this.facts(scope).pipe(switchMap(facts => facts ? of(facts.status) : read()))
                : read();
            answer = asked.pipe(
                catchError(() => of<KnownVersioning>('UNKNOWN')),
                map(status => {
                    this.known.set(key, status);
                    this.askAgainAt.set(key, Date.now() + (status === 'UNKNOWN' ? UNKNOWN_KEPT_MS : KNOWN_KEPT_MS));
                    return status;
                }),
                shareReplay({ bufferSize: 1, refCount: false }),
            );
            this.answers.set(key, answer);
        }
        return answer;
    }

    /**
     * Reads the bucket's state again now, whatever is kept: for the dialog, on opening and just
     * before a restore. `peek` and `status` then say the new answer too.
     */
    refresh(scope: ConnectionScope): Observable<KnownVersioning> {
        this.drop(keyOf(scope));
        return this.status(scope);
    }

    /**
     * What is known now, without waiting: for a menu built synchronously. Undefined until the first
     * answer. Starts asking if nobody has, or an unknown answer has been kept long enough.
     */
    peek(scope: ConnectionScope): KnownVersioning | undefined {
        this.status(scope).subscribe();
        return this.known.get(keyOf(scope));
    }

    /** What is known now, without asking the storage: undefined when nothing has asked yet. */
    cached(scope: ConnectionScope): KnownVersioning | undefined {
        return this.known.get(keyOf(scope));
    }

    /**
     * The bucket's versioning with the owner's facts, kept and asked again with the status; null
     * where they could not be read (a refusal, a failure, a connector without them), which offers
     * nothing that needs them. A failure is asked again on the next call after UNKNOWN_KEPT_MS.
     */
    facts(scope: ConnectionScope): Observable<BucketVersioningFacts | null> {
        const key = keyOf(scope);
        this.dropIfOld(key);
        let answer = this.factAnswers.get(key);
        if (!answer) {
            const connector = this.connectors.for(scope);
            answer = (connector.readVersioningFacts?.(scope) ?? of(null)).pipe(
                catchError(() => {
                    setTimeout(() => {
                        if (this.factAnswers.get(key) === answer) { this.factAnswers.delete(key); this.knownFacts.delete(key); }
                    }, UNKNOWN_KEPT_MS);
                    return of(null);
                }),
                map(facts => {
                    this.knownFacts.set(key, facts);
                    if (facts) {
                        this.known.set(key, facts.status);
                        this.askAgainAt.set(key, Date.now() + KNOWN_KEPT_MS);
                    }
                    return facts;
                }),
                shareReplay({ bufferSize: 1, refCount: false }),
            );
            this.factAnswers.set(key, answer);
        }
        return answer;
    }

    /**
     * The facts, and again each time `forget` drops this bucket (versioning turned on or
     * suspended): for a view that stays open across the change.
     */
    watchFacts(scope: ConnectionScope): Observable<BucketVersioningFacts | null> {
        return this.forgotten.pipe(
            filter(storage => storage.connectionId === scope.connectionId && storage.rootId === scope.rootId),
            startWith(undefined),
            switchMap(() => this.facts(scope)));
    }

    /** The facts known now, without waiting; undefined until the first answer. Starts asking. */
    peekFacts(scope: ConnectionScope): BucketVersioningFacts | null | undefined {
        this.facts(scope).subscribe();
        return this.knownFacts.get(keyOf(scope));
    }

    /** Drops a kept answer that is old enough to be asked again. */
    private dropIfOld(key: string): void {
        const again = this.askAgainAt.get(key);
        if (again !== undefined && Date.now() >= again) { this.drop(key); }
    }

    /**
     * Drops the kept answers, the facts with the status, since the status is read from them; `peek`
     * and `peekFacts` go on saying the old ones until the new answer lands. Unlike `forget`, the
     * views watching the facts are not told.
     */
    private drop(key: string): void {
        this.answers.delete(key);
        this.askAgainAt.delete(key);
        this.factAnswers.delete(key);
    }

    /** Drops what is known of a bucket on this connection, whichever connector read it. */
    forget(storage: Pick<StorageRef, 'connectionId' | 'rootId'>): void {
        for (const map of [this.answers, this.known, this.askAgainAt, this.factAnswers, this.knownFacts] as Map<string, unknown>[]) {
            for (const key of [...map.keys()]) {
                const [, connectionId, rootId] = JSON.parse(key) as string[];
                if (connectionId === storage.connectionId && rootId === storage.rootId) { map.delete(key); }
            }
        }
        this.forgotten.next(storage);
    }
}

function keyOf(scope: ConnectionScope): string {
    return JSON.stringify([scope.connector ?? DEFAULT_CONNECTOR, scope.connectionId, scope.rootId]);
}
