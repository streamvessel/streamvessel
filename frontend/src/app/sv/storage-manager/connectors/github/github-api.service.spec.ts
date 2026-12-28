import type { Mock } from 'vitest';
import { fakeAsync, flushMicrotasks, TestBed } from '@angular/core/testing';
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { GitHubApiService, LfsPointerFile } from './github-api.service';
import { GitHubTokenStore } from './github-token.store';
import { KeyValueStorage } from '../../../../service/runtime/key-value-storage';
import { fakeKeyValueStorage } from '../testing/fake-key-value-storage';
import { firstValueFrom } from 'rxjs';
import { SKIP_RETRY } from '../../../../interceptors/http-context-tokens';

const API = 'https://api.github.com';
const PATH = '/repos/octo/site/contents/clip.mp4?ref=s1';

const LFS_V1 = 'version https://git-lfs.github.com/spec/v1';
const POINTER = 'version https://git-lfs.github.com/spec/v1\n'
    + 'oid sha256:4d7a214614ab2935c943f9e0ff69d22eadbb8f32b1258daaa5e2ca24d17e2393\n'
    + 'size 13212672\n';

/** A blob's prefix read is a native promise, so a byte test awaits rather than flushes. */
function settle(): Promise<void> {
    return new Promise(resolve => setTimeout(resolve));
}

describe('GitHubApiService', () => {

    let api: GitHubApiService;
    let http: HttpTestingController;
    let held: Record<string, unknown>;

    beforeEach(() => {
        held = { 'GHT_c1': { accessToken: 'gho_1' } };
        TestBed.configureTestingModule({
            imports: [HttpClientTestingModule],
            providers: [
                GitHubTokenStore,
                { provide: KeyValueStorage, useValue: fakeKeyValueStorage(held) },
            ],
        });
        api = TestBed.inject(GitHubApiService);
        http = TestBed.inject(HttpTestingController);
    });

    afterEach(() => http.verify());

    function answer(status: number, headers: Record<string, string> = {}): {
        cancelled: boolean;
    } {
        const state = { cancelled: false };
        const body = new Blob([status === 200 ? 'bytes' : 'refused']).stream();
        vi.spyOn(window, 'fetch').mockResolvedValue({
            ok: status >= 200 && status < 300,
            status,
            headers: new Headers(headers),
            // Whether the body was cancelled is the only way to see that a refused
            // connection is not left open.
            body: Object.assign(body, {
                cancel: () => {
                    state.cancelled = true;
                    return Promise.resolve();
                },
            }),
        } as unknown as Response);
        return state;
    }

    describe('a file stored in Git LFS', () => {

        it('refuses the bytes, saying how big the real file is', async () => {
            const failure = firstValueFrom(api.bytes('c1', PATH))
                .then(() => null, (e: Error) => e);
            await settle();

            http.expectOne(API + PATH).flush(new Blob([POINTER]));

            const message = (await failure)?.message ?? '';
            expect(message).toContain('Git LFS');
            expect(message).toContain('12.6 MB');
        });

        // The download path fetches the real bytes from this, so the hash has to arrive
        // spelled as the pointer wrote it rather than only described in the message.
        it('carries the hash and the size to the caller', async () => {
            const failure = firstValueFrom(api.bytes('c1', PATH))
                .then(() => null, (e: Error) => e);
            await settle();

            http.expectOne(API + PATH).flush(new Blob([POINTER]));

            const refusal = await failure as LfsPointerFile;
            expect(refusal instanceof LfsPointerFile).toBe(true);
            expect(refusal.oid)
                .toBe('sha256:4d7a214614ab2935c943f9e0ff69d22eadbb8f32b1258daaa5e2ca24d17e2393');
            expect(refusal.size).toBe(13212672);
        });

        // A short document can open with that line and still be a document. Refusing to
        // copy one is the same wrongness pointing the other way.
        it('is not a pointer without a valid object id and size', fakeAsync(() => {
            const documents = [
                `${LFS_V1}\nsize 12\n`,
                `${LFS_V1}\noid not-an-object-id\nsize 12\n`,
                `${LFS_V1}\noid sha256:abc123\nsize twelve\n`,
            ];
            const read: string[] = [];
            documents.forEach(body => {
                api.text('c1', PATH).subscribe(t => read.push(t));
                flushMicrotasks();
                http.expectOne(API + PATH).flush(body);
            });

            expect(read).toEqual(documents);
        }));

        // git-lfs still accepts two pre-release version lines. A repository that adopted
        // LFS before the rename serves them, and missing one copies a 130-byte file.
        ['https://hawser.github.com/spec/v1', 'http://git-media.io/v/2'].forEach(version => {
            it(`is recognised when the pointer names ${version}`, fakeAsync(() => {
                let text: string;
                api.text('c1', PATH).subscribe(t => text = t);
                flushMicrotasks();

                http.expectOne(API + PATH).flush(POINTER.replace('https://git-lfs.github.com/spec/v1', version));

                expect(text).toContain('Git LFS');
            }));
        });

        it('explains itself on the text path rather than failing', fakeAsync(() => {
            let text: string;
            api.text('c1', PATH).subscribe(t => text = t);
            flushMicrotasks();

            http.expectOne(API + PATH).flush(POINTER);

            expect(text).toContain('Git LFS');
            expect(text).toContain('sha256:4d7a214614ab2935c943f9e0ff69d22eadbb8f32b1258daaa5e2ca24d17e2393');
            expect(text).toContain('12.6 MB');
        }));
    });

    describe('a file that is not a pointer', () => {

        // The version line inside longer content is what a how-to about LFS looks like.
        const QUOTING = 'Git LFS replaces the file with a pointer whose first line reads\n'
            + 'version https://git-lfs.github.com/spec/v1\n'
            + 'and the rest of which names the object.\n';

        it('is handed back unchanged when it quotes the version line', fakeAsync(() => {
            let text: string;
            api.text('c1', PATH).subscribe(t => text = t);
            flushMicrotasks();

            http.expectOne(API + PATH).flush(QUOTING);

            expect(text).toBe(QUOTING);
        }));

        it('is handed back as bytes when it quotes the version line', async () => {
            const bytes = firstValueFrom(api.bytes('c1', PATH));
            await settle();

            http.expectOne(API + PATH).flush(new Blob([QUOTING]));

            expect(await (await bytes).text()).toBe(QUOTING);
        });

        it('is handed back unchanged when it is short and ordinary', fakeAsync(() => {
            let text: string;
            api.text('c1', PATH).subscribe(t => text = t);
            flushMicrotasks();

            http.expectOne(API + PATH).flush('hello\n');

            expect(text).toBe('hello\n');
        }));

        // Totality: a body over the threshold cannot be a pointer however it starts.
        it('is handed back unchanged when it opens with the version line but runs long', fakeAsync(() => {
            const long = POINTER + 'x'.repeat(1024);
            let text: string;
            api.text('c1', PATH).subscribe(t => text = t);
            flushMicrotasks();

            http.expectOne(API + PATH).flush(long);

            expect(text).toBe(long);
        }));
    });

    describe('a rate limit', () => {

        /** Future: a reset already past is clamped to now, which its own test covers. */
        const RESET = Math.floor(Date.now() / 1000) + 3600;

        function flushRefusal(headers: Record<string, string>, status = 403): void {
            http.expectOne(API + PATH).flush('', { status, statusText: 'Forbidden', headers });
        }

        it('says when GitHub will allow more requests', fakeAsync(() => {
            let failure: Error;
            api.text('c1', PATH).subscribe({ error: e => failure = e });
            flushMicrotasks();

            flushRefusal({ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(RESET) });

            expect(failure.message).toContain('rate limit');
            expect(failure.message).toContain(new Date(RESET * 1000).toLocaleTimeString());
        }));

        // GitHub answers a limit with either status, so matching 403 alone lets this through raw.
        it('reads a 429 the same way', fakeAsync(() => {
            let failure: Error;
            api.text('c1', PATH).subscribe({ error: e => failure = e });
            flushMicrotasks();

            flushRefusal({ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(RESET) }, 429);

            expect(failure.message).toContain(new Date(RESET * 1000).toLocaleTimeString());
        }));

        it('prefers retry-after over the reset time', fakeAsync(() => {
            const now = new Date('2026-09-12T10:00:00Z').getTime();
            vi.spyOn(Date, 'now').mockReturnValue(now);
            let failure: Error;
            api.text('c1', PATH).subscribe({ error: e => failure = e });
            flushMicrotasks();

            flushRefusal({
                'retry-after': '60',
                'x-ratelimit-remaining': '0',
                'x-ratelimit-reset': String(RESET),
            });

            expect(failure.message).toContain(new Date(now + 60_000).toLocaleTimeString());
        }));

        it('reaches the byte path too', async () => {
            const failure = firstValueFrom(api.bytes('c1', PATH))
                .then(() => null, (e: Error) => e);
            await settle();

            http.expectOne(API + PATH).flush(null, {
                status: 403, statusText: 'Forbidden',
                headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(RESET) },
            });

            expect((await failure)?.message ?? '')
                .toContain(new Date(RESET * 1000).toLocaleTimeString());
        });

        // A client clock running fast would otherwise name a time already past, and the
        // user retries straight into the same refusal.
        it('never names a time that has already gone', fakeAsync(() => {
            let failure: Error;
            const past = Math.floor(Date.now() / 1000) - 3600;
            api.text('c1', PATH).subscribe({ error: e => failure = e });
            flushMicrotasks();

            flushRefusal({ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(past) });

            expect(failure.message).not.toContain(new Date(past * 1000).toLocaleTimeString());
        }));

        // A permissions refusal carries the headers too, but with the count left over.
        it('leaves a refusal carrying neither signal alone', fakeAsync(() => {
            let failure: {
                status?: number;
            };
            api.text('c1', PATH).subscribe({ error: e => failure = e });
            flushMicrotasks();

            flushRefusal({ 'x-ratelimit-remaining': '4321', 'x-ratelimit-reset': String(RESET) });

            expect(failure.status).toBe(403);
        }));

        it('leaves the sign-in refusal alone', fakeAsync(() => {
            let failure: Error;
            api.text('c1', PATH).subscribe({ error: e => failure = e });
            flushMicrotasks();

            flushRefusal({}, 401);
            flushMicrotasks();

            expect(failure.name).toBe('GitHubNotSignedIn');
            expect(held['GHT_c1']).toBeUndefined();
        }));
    });

    describe('redirected', () => {

        const ASSET = '/repos/octo/site/releases/assets/9001';

        it('sends the token and the accept it was given', async () => {
            answer(200);

            const stream = await firstValueFrom(api.redirected('c1', ASSET, 'application/x-thing'));

            expect(await new Response(stream).text()).toBe('bytes');
            const [url, init] = vi.mocked((window.fetch as Mock)).mock.lastCall;
            expect(url).toBe(API + ASSET);
            expect(init.headers.Authorization).toBe('Bearer gho_1');
            expect(init.headers.Accept).toBe('application/x-thing');
        });

        it('says an expired artifact is gone rather than naming the status', async () => {
            const state = answer(410);

            const failure = await firstValueFrom(api.redirected('c1', ASSET, 'a')).catch(e => e);

            expect(failure.message).toContain('deleted when it expires');
            expect(state.cancelled).toBe(true);
        });

        it('says a file the listing still shows was not found', async () => {
            answer(404);

            const failure = await firstValueFrom(api.redirected('c1', ASSET, 'a')).catch(e => e);

            expect(failure.message).toContain('did not find');
        });

        // The same wording the other reads produce: a rate limit is not a fact about this
        // one file, and a bare 403 gives the user nothing to act on.
        it('names the time the rate limit allows more', async () => {
            const reset = Math.floor(Date.now() / 1000) + 3600;
            answer(403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) });

            const failure = await firstValueFrom(api.redirected('c1', ASSET, 'a')).catch(e => e);

            expect(failure.message).toContain('rate limit');
            expect(failure.message).toContain(new Date(reset * 1000).toLocaleTimeString());
        });

        // A token cannot be refreshed, so one kept after a refusal fails every later call
        // with nothing saying the connection has to be signed in again.
        it('forgets a refused token so the connection can be signed in again', async () => {
            answer(401);

            const failure = await firstValueFrom(api.redirected('c1', ASSET, 'a')).catch(e => e);

            expect(failure.name).toBe('GitHubNotSignedIn');
            expect(held['GHT_c1']).toBeUndefined();
        });

        it('keeps a plain refusal as a status the user can report', async () => {
            answer(500);

            const failure = await firstValueFrom(api.redirected('c1', ASSET, 'a')).catch(e => e);

            expect(failure.message).toContain('(500)');
        });
    });

    describe('lfsBatch', () => {

        const BATCH = 'https://github.com/octo/site.git/info/lfs/objects/batch';
        const LFS_JSON = 'application/vnd.git-lfs+json';

        it('posts to the repository LFS endpoint with the connection token', fakeAsync(() => {
            let answered: unknown;
            api.lfsBatch('c1', 'octo/site', { operation: 'download' }).subscribe(a => answered = a);
            flushMicrotasks();

            const sent = http.expectOne(BATCH);
            expect(sent.request.method).toBe('POST');
            expect(sent.request.headers.get('Authorization')).toBe('Bearer gho_1');
            expect(sent.request.headers.get('Accept')).toBe(LFS_JSON);
            expect(sent.request.headers.get('Content-Type')).toBe(LFS_JSON);
            expect(sent.request.body).toEqual({ operation: 'download' });
            sent.flush({ objects: [] });

            expect(answered).toEqual({ objects: [] });
        }));

        it('opts out of automatic retry', fakeAsync(() => {
            api.lfsBatch('c1', 'octo/site', {}).subscribe();
            flushMicrotasks();

            const request = http.expectOne(BATCH);
            expect(request.request.context.get(SKIP_RETRY)).toBe(true);
            request.flush({});
        }));

        it('forgets a refused token so the connection can be signed in again', fakeAsync(() => {
            let failure: Error;
            api.lfsBatch('c1', 'octo/site', {}).subscribe({ error: e => failure = e });
            flushMicrotasks();

            http.expectOne(BATCH).flush('', { status: 401, statusText: 'Unauthorized' });
            flushMicrotasks();

            expect(failure.name).toBe('GitHubNotSignedIn');
            expect(held['GHT_c1']).toBeUndefined();
        }));

        it('names the time the rate limit allows more', fakeAsync(() => {
            const reset = Math.floor(Date.now() / 1000) + 3600;
            let failure: Error;
            api.lfsBatch('c1', 'octo/site', {}).subscribe({ error: e => failure = e });
            flushMicrotasks();

            http.expectOne(BATCH).flush('', {
                status: 403, statusText: 'Forbidden',
                headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) },
            });

            expect(failure.message).toContain('rate limit');
        }));
    });

    describe('signedStream', () => {

        const HREF = 'https://github-cloud.githubusercontent.com/storage/k/1?sig=abc';

        // The signature is in the URL. A token on top would be sent to a host the
        // connection's own credential has no business reaching.
        it('fetches the link with no Authorization header', async () => {
            answer(200);

            const stream = await firstValueFrom(api.signedStream(HREF));

            expect(await new Response(stream).text()).toBe('bytes');
            const [url, init] = vi.mocked((window.fetch as Mock)).mock.lastCall;
            expect(url).toBe(HREF);
            expect(new Headers(init.headers ?? {}).get('Authorization')).toBeNull();
        });

        // A 401 here is the signature's, not the token's: signing the connection out over
        // an expired link would log the user out of GitHub for nothing.
        it('leaves the connection signed in when the link is refused', async () => {
            answer(401);

            const failure = await firstValueFrom(api.signedStream(HREF)).catch(e => e);

            expect(held['GHT_c1']).toEqual({ accessToken: 'gho_1' });
            expect(failure.message).toContain('(401)');
        });

        it('says when GitHub will allow more requests', async () => {
            const reset = Math.floor(Date.now() / 1000) + 3600;
            answer(403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) });

            const failure = await firstValueFrom(api.signedStream(HREF)).catch(e => e);

            expect(failure.message).toContain('rate limit');
        });

        it('does not leave a refused connection open', async () => {
            const state = answer(500);

            await firstValueFrom(api.signedStream(HREF)).catch(e => e);

            expect(state.cancelled).toBe(true);
        });
    });
});
