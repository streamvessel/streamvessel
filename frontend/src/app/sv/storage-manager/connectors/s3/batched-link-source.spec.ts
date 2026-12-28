import { HttpErrorResponse } from '@angular/common/http';
import { from, mergeMap, Observable, of, Subject, throwError } from 'rxjs';
import { BatchedLinkSource, LINK_LIFE_MARGIN_MS, LinkBatching, SignedBatch } from './batched-link-source';
import { UPLOAD_LINKS_PER_REQUEST } from './file-upload.service';

const HOUR_MINUTES = 60;
const HOUR_MS = HOUR_MINUTES * 60_000;

function linkOf(key: string, signing = 1): string {
    return `https://b.test/${key}?signing=${signing}`;
}

function answer(keys: readonly string[], signing = 1, expiresInMinutes = HOUR_MINUTES): SignedBatch<string> {
    return { links: keys.map(key => ({ key, value: linkOf(key, signing) })), expiresInMinutes };
}

function failedWith(status: number): HttpErrorResponse {
    return new HttpErrorResponse({ status, statusText: 'x' });
}

const keyOf = (index: number, prefix = 'folder/') => `${prefix}${index}.txt`;

function keysOf(count: number, prefix = 'folder/'): string[] {
    return Array.from({ length: count }, (_, i) => keyOf(i, prefix));
}

describe('BatchedLinkSource', () => {
    let now: number;
    let batches: string[][];
    let singles: string[];
    let signBatch: (keys: readonly string[]) => Observable<SignedBatch<string>>;
    let source: BatchedLinkSource<string>;

    beforeEach(() => {
        now = 0;
        batches = [];
        singles = [];
        signBatch = keys => of(answer(keys));
        source = sourceWith({ perRequest: UPLOAD_LINKS_PER_REQUEST });
    });

    /** Records every request and single signature; `signOne` answers a single one. */
    function sourceWith(batching: LinkBatching, signOne = (key: string) => of(linkOf(key, 0))): BatchedLinkSource<string> {
        return new BatchedLinkSource<string>(keys => {
            batches.push([...keys]);
            return signBatch(keys);
        }, key => {
            singles.push(key);
            return signOne(key);
        }, batching, () => now);
    }

    function aheadSource(firstRequest: number, aheadBelow: number): BatchedLinkSource<string> {
        return sourceWith({ perRequest: UPLOAD_LINKS_PER_REQUEST, firstRequest, aheadBelow });
    }

    function linksFor(keys: readonly string[], concurrency = 4): string[] {
        const links: string[] = [];
        from(keys).pipe(mergeMap(key => source.linkFor(key), concurrency)).subscribe(link => links.push(link));
        return links;
    }

    it('signs 500 queued keys in ceil(500 / 100) requests, each key its own link', () => {
        const keys = keysOf(500);
        source.queued(keys);

        const links = linksFor(keys);

        expect(batches.length).toBe(Math.ceil(500 / UPLOAD_LINKS_PER_REQUEST));
        expect(batches.every(batch => batch.length <= UPLOAD_LINKS_PER_REQUEST)).toBe(true);
        expect(singles).toEqual([]);
        expect(links).toEqual(keys.map(key => linkOf(key)));
    });

    it('signs 10,000 queued keys in 100 requests', () => {
        const keys = keysOf(10_000);
        source.queued(keys);

        expect(linksFor(keys).length).toBe(10_000);
        expect(batches.length).toBe(100);
    });

    it('does not queue again a key whose fresh link it already holds', () => {
        source.queued(['a', 'b']);
        linksFor(['a']);

        source.queued(['b', 'c']);
        linksFor(['c']);

        expect(batches).toEqual([['a', 'b'], ['c']]);
        expect(linksFor(['b'])).toEqual([linkOf('b')]);
    });

    it('signs the keys in the order they were queued, starting with the one asked for', () => {
        source.queued(['a', 'b', 'c']);

        linksFor(['b']);

        expect(batches).toEqual([['b', 'a', 'c']]);
    });

    it('signs a key it was never told of along with the queued ones', () => {
        source.queued(['a', 'b']);

        linksFor(['retried']);

        expect(batches).toEqual([['retried', 'a', 'b']]);
    });

    it('hands each link out once, so a second upload of the key is signed afresh', () => {
        source.queued(['a']);

        expect(linksFor(['a', 'a'], 1)).toEqual([linkOf('a'), linkOf('a')]);
        expect(batches).toEqual([['a'], ['a']]);
    });

    it('lets every file waiting on one request share it', () => {
        const pending = new Subject<SignedBatch<string>>();
        signBatch = () => pending;
        source.queued(['a', 'b', 'c', 'd']);

        const links = linksFor(['a', 'b', 'c', 'd']);
        pending.next(answer(['a', 'b', 'c', 'd']));
        pending.complete();

        expect(batches.length).toBe(1);
        expect(links.length).toBe(4);
    });

    describe('with a small first request and signing ahead', () => {
        it('starts with the first request alone, so the first link takes one small round trip', () => {
            source = aheadSource(8, 50);
            source.queued(keysOf(250));

            const pending = new Subject<SignedBatch<string>>();
            signBatch = () => pending;
            source.linkFor(keyOf(0)).subscribe();

            expect(batches.map(batch => batch.length)).toEqual([8]);
        });

        it('signs the next hundred while the first links are in use, before anyone asks for them', () => {
            source = aheadSource(8, 50);
            source.queued(keysOf(250));

            source.linkFor(keyOf(0)).subscribe();

            expect(batches.map(batch => batch.length)).toEqual([8, 100]);
            expect(batches[1][0]).toBe(keyOf(8));
        });

        it('keeps one request ahead of the links handed out, and never waits on the next', () => {
            source = aheadSource(8, 50);
            const keys = keysOf(250);
            source.queued(keys);
            const requests: Subject<SignedBatch<string>>[] = [];
            const asked: (readonly string[])[] = [];
            signBatch = batch => {
                const request = new Subject<SignedBatch<string>>();
                requests.push(request);
                asked.push(batch);
                return request;
            };
            const answerRequest = (index: number) => {
                requests[index].next(answer(asked[index]));
                requests[index].complete();
            };
            const handedOut: string[] = [];
            const take = (from: number, to: number) => keys.slice(from, to)
                .forEach(key => source.linkFor(key).subscribe(link => handedOut.push(link)));

            take(0, 1);
            answerRequest(0);
            expect(handedOut.length, 'the first link, from the first request').toBe(1);
            expect(requests.length, 'the next request, started on the first link').toBe(2);

            // While the hundred are signed, the other seven of the first request are used.
            take(1, 8);
            answerRequest(1);
            // 100 links in hand: nothing more is asked for until fewer than 50 are left.
            take(8, 58);
            expect(requests.length, 'not below 50 links left yet').toBe(2);
            take(58, 59);
            expect(requests.length, 'below 50 left: the next hundred are asked for').toBe(3);
            expect(handedOut.length).toBe(59);
            expect(batches.map(batch => batch.length)).toEqual([8, 100, 100]);
            expect(singles).toEqual([]);
        });

        it('lets a key that is in the request ahead wait on it, not sign it again', () => {
            source = aheadSource(8, 50);
            source.queued(keysOf(250));
            const requests: Subject<SignedBatch<string>>[] = [];
            const asked: (readonly string[])[] = [];
            signBatch = keys => {
                const request = new Subject<SignedBatch<string>>();
                requests.push(request);
                asked.push(keys);
                return request;
            };

            source.linkFor(keyOf(0)).subscribe();
            requests[0].next(answer(asked[0]));
            requests[0].complete();
            let link: string | undefined;
            source.linkFor(keyOf(8)).subscribe(signed => link = signed);
            expect(batches.length, 'no third request for a key the second holds').toBe(2);

            requests[1].next(answer(asked[1]));
            requests[1].complete();
            expect(link).toBe(linkOf(keyOf(8)));
        });

        it('signs nothing ahead once the queue is empty', () => {
            source = aheadSource(8, 50);
            source.queued(keysOf(5));

            linksFor(keysOf(5));

            expect(batches.map(batch => batch.length)).toEqual([5]);
        });
    });

    describe('a link signed long enough ago', () => {
        it('is used while it has at least the margin left', () => {
            source.queued(['a', 'b']);
            linksFor(['a']);

            now = HOUR_MS - LINK_LIFE_MARGIN_MS;

            expect(linksFor(['b'])).toEqual([linkOf('b')]);
            expect(batches.length).toBe(1);
        });

        it('is signed again once less is left, with every other one gone stale', () => {
            source.queued(['a', 'b', 'c']);
            linksFor(['a']);
            signBatch = keys => of(answer(keys, 2));

            now = HOUR_MS - LINK_LIFE_MARGIN_MS + 1;

            expect(linksFor(['b', 'c'], 1)).toEqual([linkOf('b', 2), linkOf('c', 2)]);
            expect(batches).toEqual([['a', 'b', 'c'], ['b', 'c']]);
        });

        it('counts from when the request was sent, not from when it was answered', () => {
            const pending = new Subject<SignedBatch<string>>();
            signBatch = () => pending;
            source.queued(['a', 'b']);
            linksFor(['a']);
            now = 10 * 60_000;
            pending.next(answer(['a', 'b']));
            pending.complete();
            signBatch = keys => of(answer(keys, 2));

            now = HOUR_MS - LINK_LIFE_MARGIN_MS + 1;

            expect(linksFor(['b'])).toEqual([linkOf('b', 2)]);
        });
    });

    describe('a request the backend refuses', () => {
        it('lets the file that asked sign its own link instead', () => {
            signBatch = () => throwError(() => failedWith(403));
            source.queued(['a', 'b']);

            expect(linksFor(['a'])).toEqual([linkOf('a', 0)]);
            expect(singles).toEqual(['a']);
        });

        it('signs each key it held alone from then on, and keeps batching the rest', () => {
            const keys = keysOf(250);
            let failures = 1;
            signBatch = batchKeys => failures-- > 0 ? throwError(() => failedWith(403)) : of(answer(batchKeys));
            source.queued(keys);

            const links = linksFor(keys);

            expect(links.length).toBe(250);
            expect(singles).toEqual(keys.slice(0, UPLOAD_LINKS_PER_REQUEST));
            // The failed batch, then the 150 keys after it.
            expect(batches.length).toBe(1 + Math.ceil(150 / UPLOAD_LINKS_PER_REQUEST));
        });

        // A 501 is an older backend's other answer for a route it lacks.
        for (const status of [404, 501]) {
            it(`treats a backend without the route (${status}) as refusing, and signs alone`, () => {
                signBatch = () => throwError(() => failedWith(status));
                source.queued(['a', 'b']);

                expect(linksFor(['a', 'b'], 1)).toEqual([linkOf('a', 0), linkOf('b', 0)]);
                expect(batches.length).toBe(1);
            });
        }

        it('lets the file that asked sign alone when the answer leaves its key out', () => {
            signBatch = keys => of(answer(keys.filter(key => key !== 'b')));
            source.queued(['a', 'b']);

            expect(linksFor(['a', 'b'], 1)).toEqual([linkOf('a'), linkOf('b', 0)]);
        });

        it('signs alone for an answer without a lifetime, rather than hand out links it cannot age', () => {
            signBatch = keys => of({ links: answer(keys).links } as SignedBatch<string>);
            source.queued(['a']);

            expect(linksFor(['a'])).toEqual([linkOf('a', 0)]);
        });
    });

    describe('a signer one key can fail as a whole (failsAsOne)', () => {
        const POISONED = 'b';
        let poisonedSingles: number;

        beforeEach(() => {
            poisonedSingles = 0;
            signBatch = keys => keys.includes(POISONED) ? throwError(() => failedWith(502)) : of(answer(keys));
            source = sourceWith({ perRequest: 3, failsAsOne: true }, key => {
                if (key === POISONED) {
                    poisonedSingles++;
                    return throwError(() => failedWith(502));
                }
                return of(linkOf(key, 0));
            });
        });

        it('fails only the key that cannot be signed, signing the rest of that request alone', () => {
            const keys = ['a', 'b', 'c', 'd', 'e', 'f'];
            source.queued(keys);
            const links: string[] = [];
            const failed: string[] = [];

            for (const key of keys) {
                source.linkFor(key).subscribe({ next: link => links.push(link), error: () => failed.push(key) });
            }

            expect(failed).toEqual([POISONED]);
            expect(links).toEqual([linkOf('a', 0), linkOf('c', 0), linkOf('d'), linkOf('e'), linkOf('f')]);
            expect(batches, 'the poisoned key is in one request, not every one after it').toEqual([['a', 'b', 'c'], ['d', 'e', 'f']]);
            expect(poisonedSingles).toBe(1);
        });

        it('still fails the files waiting on a lost connection or a 429, which no one key causes', () => {
            for (const failure of [failedWith(0), failedWith(429)]) {
                signBatch = () => throwError(() => failure);
                source.queued(['x', 'y']);
                const caught: unknown[] = [];

                source.linkFor('x').subscribe({ error: error => caught.push(error) });

                expect(caught).toEqual([failure]);
            }
            expect(singles).toEqual([]);
        });
    });

    describe('a request that fails for another reason', () => {
        for (const [label, failure] of [
            ['a 5xx', failedWith(503)], ['a 429', failedWith(429)], ['no answer', failedWith(0)],
        ] as const) {
            it(`fails the files waiting on it with ${label}, signing none alone`, () => {
                signBatch = () => throwError(() => failure);
                source.queued(['a', 'b', 'c']);
                const caught: unknown[] = [];

                source.linkFor('a').subscribe({ error: error => caught.push(error) });

                expect(caught).toEqual([failure]);
                expect(singles).toEqual([]);
            });
        }

        it('puts its keys back at the head of the queue for the next request', () => {
            let failures = 1;
            signBatch = keys => failures-- > 0 ? throwError(() => failedWith(502)) : of(answer(keys));
            source.queued(['a', 'b', 'c']);
            source.linkFor('a').subscribe({ error: () => undefined });
            source.queued(['d']);

            expect(linksFor(['b'])).toEqual([linkOf('b')]);
            expect(batches).toEqual([['a', 'b', 'c'], ['b', 'a', 'c', 'd']]);
        });

        it('leaves no key stranded when building the request throws', () => {
            let throws = 1;
            signBatch = keys => {
                if (throws-- > 0) {
                    throw new Error('could not build the request');
                }
                return of(answer(keys));
            };
            source.queued(['a', 'b']);
            source.linkFor('a').subscribe({ error: () => undefined });

            expect(linksFor(['b'])).toEqual([linkOf('b')]);
        });
    });

    describe('a file that stops waiting', () => {
        it('does not stop the request the others wait on', () => {
            const pending = new Subject<SignedBatch<string>>();
            signBatch = () => pending;
            source.queued(['a', 'b']);
            const cancelled = source.linkFor('a').subscribe();
            const links: string[] = [];
            source.linkFor('b').subscribe(link => links.push(link));

            cancelled.unsubscribe();
            pending.next(answer(['a', 'b']));
            pending.complete();

            expect(links).toEqual([linkOf('b')]);
            expect(batches.length).toBe(1);
        });

        it('leaves its signed link for the file that replaces it at the same key', () => {
            const pending = new Subject<SignedBatch<string>>();
            signBatch = () => pending;
            source.queued(['a']);
            const replaced = source.linkFor('a').subscribe();
            replaced.unsubscribe();
            pending.next(answer(['a']));
            pending.complete();

            expect(linksFor(['a'])).toEqual([linkOf('a')]);
            expect(batches.length).toBe(1);
        });
    });

    describe('release', () => {
        it('stops a request in flight and lets its waiting files sign alone', () => {
            let unsubscribed = false;
            signBatch = () => new Observable<SignedBatch<string>>(() => () => unsubscribed = true);
            source.queued(['a', 'b']);
            const links: string[] = [];
            source.linkFor('a').subscribe(link => links.push(link));

            source.release();

            expect(unsubscribed).toBe(true);
            expect(links).toEqual([linkOf('a', 0)]);
        });

        it('drops every link and queued key it held', () => {
            source.queued(['a', 'b', 'c']);
            linksFor(['a']);

            source.release();
            linksFor(['b']);

            expect(batches).toEqual([['a', 'b', 'c'], ['b']]);
        });
    });
});
