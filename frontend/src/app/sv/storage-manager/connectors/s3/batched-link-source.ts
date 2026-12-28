import { AsyncSubject, defer, Observable, of, Subscription, switchMap, throwError } from 'rxjs';
import { HttpErrorResponse } from '@angular/common/http';
import { refusedForGood } from '../../../../interceptors/retry-interceptor.service';

/** One request's answer: a value per key it signed, each lasting `expiresInMinutes` from the send. */
export interface SignedBatch<T> {
    links: { key: string; value: T }[];
    expiresInMinutes: number;
}

/** A lost connection or a 429: what fails a request whatever keys it holds. */
function causedByNoKey(failure: unknown): boolean {
    return !(failure instanceof HttpErrorResponse) || failure.status === 0 || failure.status === 429;
}

/**
 * How much life a link must have left to be handed out. S3 checks a signature when the PUT
 * starts, so this covers the host grant, a slow start and S3's clock running ahead of ours.
 */
export const LINK_LIFE_MARGIN_MS = 5 * 60_000;

/** How many keys a source signs per request, and when it signs ahead. */
export interface LinkBatching {
    /** The most keys one request signs. */
    perRequest: number;
    /** The first request's size, if smaller: the first link then waits on fewer signatures. */
    firstRequest?: number;
    /** Signs the next request as soon as fewer fresh links than this are left, before any is asked for. */
    aheadBelow?: number;
    /**
     * The signer fails a whole request for one key it cannot sign (relay-links, for an unreadable
     * source), so such a failure signs each key alone; a lost connection or a 429 still fails the
     * waiting files.
     */
    failsAsOne?: boolean;
}

interface SignedLink<T> {
    value: T;
    expiresAt: number;
}

/**
 * Links signed many to a request ahead of use: a batch's upload links, or a copy's relay links.
 * The first file to find no link signs it with the next queued keys in one request. A request
 * belongs to the source, not to the file that started it, so a cancelled or replaced file holds up
 * no one. A refused request (a 4xx other than 429) leaves its keys to be signed alone, which
 * isolates the refused key; any other failure fails the files waiting on it and queues its keys
 * again, since a hundred single requests would fail the same way. With `aheadBelow` the next
 * request goes out while the links in hand are still in use, so no file waits on it.
 */
export class BatchedLinkSource<T> {
    /** Keys queued and not yet signed, in queue order. */
    private readonly waiting = new Set<string>();
    /** Keys of a request that failed, signed before the rest of the queue. */
    private readonly retried = new Set<string>();
    private readonly signed = new Map<string, SignedLink<T>>();
    /** The request each key is in; it emits the failure, or undefined, when it settles. */
    private readonly signing = new Map<string, AsyncSubject<unknown>>();
    /** Keys a request refused: each is signed on its own from then on. */
    private readonly alone = new Set<string>();
    private requests = new Subscription();
    private firstSent = false;

    constructor(private readonly signBatch: (keys: readonly string[]) => Observable<SignedBatch<T>>,
                private readonly signOne: (key: string) => Observable<T>,
                private readonly batching: LinkBatching,
                private readonly now: () => number = Date.now) {
    }

    /** Keys about to be uploaded, in the order they will be sent. */
    queued(keys: readonly string[]): void {
        keys.forEach(key => {
            if (!this.signing.has(key) && !this.alone.has(key) && !this.retried.has(key)
                && !this.fresh(this.signed.get(key))) {
                this.waiting.add(key);
            }
        });
    }

    /** Whether `key` was queued and its link not yet handed out. */
    holds(key: string): boolean {
        return this.waiting.has(key) || this.retried.has(key) || this.signing.has(key)
            || this.alone.has(key) || this.signed.has(key);
    }

    /** The link for `key`, signed now or already. Emits once and completes. */
    linkFor(key: string): Observable<T> {
        return defer(() => {
            const ready = this.take(key);
            if (ready !== undefined) {
                this.signAhead();
                return of(ready);
            }
            if (this.alone.has(key)) {
                return this.signOne(key);
            }
            const settled = this.signing.get(key) ?? this.request(this.nextKeys(key));
            return settled.pipe(switchMap(failure => {
                if (failure !== undefined) {
                    return throwError(() => failure);
                }
                const link = this.take(key);
                if (link === undefined) {
                    return this.signOne(key);
                }
                this.signAhead();
                return of(link);
            }));
        });
    }

    /** Stops any request in flight and forgets everything; a file still waiting signs alone. */
    release(): void {
        this.requests.unsubscribe();
        this.requests = new Subscription();
        const settles = [...new Set(this.signing.values())];
        this.waiting.clear();
        this.retried.clear();
        this.signed.clear();
        this.signing.clear();
        this.alone.clear();
        settles.forEach(settled => {
            settled.next(undefined);
            settled.complete();
        });
    }

    /** Hands out a link that still has the margin left, once; a stale one is dropped. */
    private take(key: string): T | undefined {
        const link = this.signed.get(key);
        this.signed.delete(key);
        return this.fresh(link) ? link.value : undefined;
    }

    private fresh(link: SignedLink<T> | undefined): boolean {
        return link !== undefined && link.expiresAt - this.now() >= LINK_LIFE_MARGIN_MS;
    }

    /**
     * Signs the next request when fewer fresh links than `aheadBelow` are left and none is in
     * flight, so a link is ready before it is asked for. One request ahead at most: the links
     * it holds are what keeps the next one from starting.
     */
    private signAhead(): void {
        const below = this.batching.aheadBelow;
        if (below === undefined || this.signing.size > 0 || this.waiting.size + this.retried.size === 0) {
            return;
        }
        let fresh = 0;
        for (const link of this.signed.values()) {
            if (this.fresh(link) && ++fresh >= below) {
                return;
            }
        }
        this.request(this.nextKeys());
    }

    /** `key` if given, then stale links, failed keys and the queue, up to the limit; never walks the whole queue. */
    private nextKeys(key?: string): string[] {
        const limit = this.firstSent ? this.batching.perRequest
            : this.batching.firstRequest ?? this.batching.perRequest;
        const keys = new Set<string>(key === undefined ? [] : [key]);
        const stale = [...this.signed].filter(([, link]) => !this.fresh(link)).map(([staleKey]) => staleKey);
        for (const candidates of [stale, this.retried, this.waiting]) {
            for (const candidate of candidates) {
                if (keys.size === limit) {
                    return [...keys];
                }
                keys.add(candidate);
            }
        }
        return [...keys];
    }

    private request(keys: readonly string[]): AsyncSubject<unknown> {
        this.firstSent = true;
        const settled = new AsyncSubject<unknown>();
        keys.forEach(batchKey => {
            this.signed.delete(batchKey);
            this.retried.delete(batchKey);
            this.waiting.delete(batchKey);
            this.signing.set(batchKey, settled);
        });
        const sentAt = this.now();
        const settle = (failure?: unknown) => {
            const transient = failure !== undefined && !refusedForGood(failure)
                && (!this.batching.failsAsOne || causedByNoKey(failure));
            keys.filter(batchKey => this.signing.get(batchKey) === settled).forEach(batchKey => {
                this.signing.delete(batchKey);
                if (transient) {
                    this.retried.add(batchKey);
                } else if (!this.signed.has(batchKey)) {
                    this.alone.add(batchKey);
                }
            });
            settled.next(transient ? failure : undefined);
            settled.complete();
        };
        // defer, so a request that throws while being built still settles.
        this.requests.add(defer(() => this.signBatch(keys)).subscribe({
            next: answer => {
                const minutes = answer?.expiresInMinutes;
                if (!Number.isFinite(minutes)) {
                    return;
                }
                (answer.links ?? []).forEach(({ key: signedKey, value }) => {
                    if (this.signing.get(signedKey) === settled) {
                        this.signed.set(signedKey, { value, expiresAt: sentAt + minutes * 60_000 });
                    }
                });
            },
            error: failure => settle(failure ?? new Error('Signing the links failed')),
            complete: () => settle(),
        }));
        return settled;
    }
}
