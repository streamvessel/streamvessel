import { Injectable } from '@angular/core';
import { HttpClient, HttpErrorResponse, HttpHeaders, HttpResponse } from '@angular/common/http';
import { catchError, from, map, Observable, of, switchMap, throwError } from 'rxjs';
import { noRetry } from '../../../../interceptors/http-context-tokens';
import { GitHubNotSignedIn, GitHubTokenStore } from './github-token.store';

export const GITHUB_API = 'https://api.github.com';
const PAGE_SIZE = 100;
/** A page that never shrinks would otherwise loop forever. */
const MAX_PAGES = 100;
const API_VERSION = '2022-11-28';

/**
 * Where a release asset's redirect and an LFS object's signed link both land. The grant is
 * the connector's to ask for, not this service's.
 *
 * Concurrent transfers de-duplicate onto one dialog by the joined origin list, so a second
 * list here would open a second dialog for the same host.
 */
export const CONTENT_ORIGINS = ['https://*.githubusercontent.com/*'];
export const CONTENT_LABEL = 'githubusercontent.com';
export const CONTENT_REASON =
    'GitHub serves release downloads and large files from a separate address. '
    + 'Browsing a repository already works without it.';

const LFS_JSON = 'application/vnd.git-lfs+json';

function refusedDownload(response: Response): Error {
    const waiting = waitMessage(response.status, name => response.headers.get(name));
    return new Error(waiting ?? downloadRefusal(response.status));
}

function downloadRefusal(status: number): string {
    if (status === 410) {
        return 'GitHub no longer has this file. An artifact is deleted when it expires.';
    }
    if (status === 404) {
        return 'GitHub did not find this file. It may have been deleted since the list was read.';
    }
    return `GitHub refused the download (${status}).`;
}

/** Every GitHub read, with the connection's token on it. */
@Injectable({ providedIn: 'root' })
export class GitHubApiService {

    constructor(private http: HttpClient,
                private tokens: GitHubTokenStore) {
    }

    // Every request carries noRetry: a revoked host grant or an offline tab arrives as
    // status 0, which the retry interceptor would re-send five times over half a minute.
    // `accept` names another media type where an endpoint needs one: the contents API
    // describes a file of 1 to 100 MB only as `application/vnd.github.object`.
    get<T>(connectionId: string, path: string, accept = 'application/vnd.github+json'): Observable<T> {
        return this.authed(connectionId, token => this.http.get<T>(GITHUB_API + path, {
            headers: this.headers(token, accept), ...noRetry(),
        }));
    }

    /**
     * A release asset or an artifact: GitHub answers these with a redirect to its object
     * storage, on a host the extension is not granted at sign-in. `fetch`, not HttpClient,
     * because only fetch can hand back a stream — and because the redirect drops the
     * Authorization header on its way across origins, which is what lets the signed URL
     * accept the request.
     *
     * The caller grants the host first: the redirect is followed transparently, so there
     * is no moment after this to ask. It also names the accept: the two endpoints do not
     * take the same one, and the wrong one is refused rather than redirected.
     */
    redirected(connectionId: string, path: string, accept: string): Observable<ReadableStream> {
        return this.streamed(async signal => {
            const token = await this.tokens.get(connectionId);
            if (!token) {
                throw new GitHubNotSignedIn();
            }
            return fetch(GITHUB_API + path, {
                headers: {
                    Authorization: `Bearer ${token.accessToken}`,
                    Accept: accept,
                    'X-GitHub-Api-Version': API_VERSION,
                },
                signal,
            });
        }, async response => {
            if (response.status === 401) {
                await this.tokens.remove(connectionId);
                return new GitHubNotSignedIn();
            }
            return refusedDownload(response);
        });
    }

    /**
     * An LFS object's bytes from the signed link: no token, the signature is in the URL. A
     * 401 belongs to the signature rather than to the connection, so — unlike `redirected`
     * — it leaves the stored token alone.
     */
    signedStream(url: string): Observable<ReadableStream> {
        return this.streamed(signal => fetch(url, { signal }), refusedDownload);
    }

    /**
     * Where an LFS object's bytes live. An absolute URL on github.com rather than the API
     * host, and its own media type both ways.
     */
    lfsBatch<T>(connectionId: string, repo: string, body: unknown): Observable<T> {
        return this.authed(connectionId, token => this.http.post<T>(
            `https://github.com/${repo}.git/info/lfs/objects/batch`, body, {
                headers: new HttpHeaders({
                    Authorization: `Bearer ${token}`,
                    Accept: LFS_JSON,
                    'Content-Type': LFS_JSON,
                }),
                ...noRetry(),
            })).pipe(catchError(rateLimited));
    }

    private streamed(send: (signal: AbortSignal) => Promise<Response>,
                     refusal: (response: Response) => Error | Promise<Error>): Observable<ReadableStream> {
        return new Observable<ReadableStream>(subscriber => {
            const controller = new AbortController();
            let delivered = false;
            void (async () => {
                try {
                    const response = await send(controller.signal);
                    if (!response.ok || !response.body) {
                        // An unread body holds the connection open.
                        void response.body?.cancel();
                        throw await refusal(response);
                    }
                    delivered = true;
                    subscriber.next(response.body);
                    subscriber.complete();
                } catch (e) {
                    subscriber.error(e);
                }
            })();
            // Teardown also runs on complete, and aborting then would destroy the body the
            // caller is still reading.
            return () => {
                if (!delivered) {
                    controller.abort();
                }
            };
        });
    }

    /** The file itself rather than a record describing it. */
    text(connectionId: string, path: string): Observable<string> {
        return this.authed(connectionId, token => this.http.get(GITHUB_API + path, {
            headers: this.headers(token, 'application/vnd.github.raw'),
            responseType: 'text', ...noRetry(),
        })).pipe(
            map(body => {
                const pointer = lfsPointer(body.slice(0, LFS_MAX_BYTES), body.length);
                return pointer ? lfsExplanation(pointer) : body;
            }),
            catchError(rateLimited));
    }

    /**
     * The pointer a blob turns out to be, or null. Addressed by the blob's own sha, so
     * nothing resolves a branch and a symlink is read as itself rather than followed.
     */
    lfsPointerAt(connectionId: string, repo: string, sha: string): Observable<LfsPointer | null> {
        return this.authed(connectionId, token => this.http.get(
            `${GITHUB_API}/repos/${repo}/git/blobs/${sha}`, {
                headers: this.headers(token, 'application/vnd.github.raw'),
                responseType: 'text', ...noRetry(),
            })).pipe(
            map(body => lfsPointer(body.slice(0, LFS_MAX_BYTES), body.length)),
            catchError(rateLimited));
    }

    bytes(connectionId: string, path: string): Observable<Blob> {
        return this.authed(connectionId, token => this.http.get(GITHUB_API + path, {
            headers: this.headers(token, 'application/vnd.github.raw'),
            responseType: 'blob', observe: 'response', ...noRetry(),
        })).pipe(
            map(asMedia),
            // Only a body small enough to be a pointer is read, so a real file never
            // enters the JS heap and never waits on one.
            switchMap(blob => blob.size > LFS_MAX_BYTES
                ? of(blob)
                : from(blob.text()).pipe(map(head => {
                    const pointer = lfsPointer(head, blob.size);
                    if (pointer) {
                        throw new LfsPointerFile(pointer.oid, pointer.size);
                    }
                    return blob;
                }))),
            catchError(rateLimited));
    }

    // A page that comes back full may not be the last one. Stopping there would hide
    // everything past the hundredth entry with nothing to show for it.
    drain<T, B>(connectionId: string, path: string, pick: (body: B) => T[]): Observable<T[]> {
        const joiner = path.includes('?') ? '&' : '?';
        const page = (n: number, seen: T[]): Observable<T[]> =>
            this.get<B>(connectionId, `${path}${joiner}per_page=${PAGE_SIZE}&page=${n}`).pipe(
                switchMap(body => {
                    // HttpClient yields null for an empty 200 body.
                    const items = (body ? pick(body) : null) ?? [];
                    const all = seen.concat(items);
                    if (items.length < PAGE_SIZE) {
                        return of(all);
                    }
                    return n < MAX_PAGES
                        ? page(n + 1, all)
                        : throwError(() => new Error(`GitHub still had more after ${MAX_PAGES} pages of ${path}`));
                }));
        return page(1, []);
    }

    private headers(token: string, accept: string): HttpHeaders {
        return new HttpHeaders({
            Authorization: `Bearer ${token}`,
            Accept: accept,
            'X-GitHub-Api-Version': API_VERSION,
        });
    }

    private authed<T>(connectionId: string,
                      send: (token: string) => Observable<T>): Observable<T> {
        return from(this.tokens.get(connectionId)).pipe(
            switchMap(token => token
                ? send(token.accessToken).pipe(
                    catchError((e: HttpErrorResponse) => this.onRefusal<T>(connectionId, e)))
                : throwError(() => new GitHubNotSignedIn())));
    }

    // The token cannot be refreshed, so keeping a refused one would make every later
    // call fail the same way with nothing saying the connection needs signing in again.
    private onRefusal<T>(connectionId: string, e: HttpErrorResponse): Observable<T> {
        if (e.status !== 401) {
            return throwError(() => e);
        }
        return from(this.tokens.remove(connectionId)).pipe(
            switchMap(() => throwError(() => new GitHubNotSignedIn())));
    }
}

/**
 * The bytes arrive typed by whatever GitHub answered with, which for a file it cannot
 * classify is GitHub's own vendor type. A player refuses a source typed that way, so it is
 * better to hand over an untyped blob and let the browser work it out.
 */
function asMedia(response: HttpResponse<Blob>): Blob {
    const declared = (response.headers.get('content-type') ?? '').split(';')[0].trim();
    const usable = declared && !declared.startsWith('application/vnd.github') ? declared : '';
    return usable === response.body.type ? response.body : new Blob([response.body], { type: usable });
}

/** The first line of every Git LFS pointer, by the LFS spec. */
// git-lfs accepts all three; the two aliases are pre-release and still in its source. A
// repository that adopted LFS before the rename serves them, and missing one is the whole
// bug this check exists to stop.
const LFS_VERSIONS = [
    'version https://git-lfs.github.com/spec/v1',
    'version https://hawser.github.com/spec/v1',
    'version http://git-media.io/v/2',
];
/** A pointer is around 130 bytes; a body larger than this cannot be one. */
export const LFS_MAX_BYTES = 1024;

export interface LfsPointer {
    /** As the pointer spells it, algorithm prefix included: `sha256:<hex>`. */
    oid: string;
    size: number;
}

/** The read found a pointer where the file was expected. Only the download path looks
 *  inside it; every other caller reads the message. */
export class LfsPointerFile extends Error implements LfsPointer {

    constructor(readonly oid: string, readonly size: number) {
        super(lfsRefusal({ oid, size }));
        this.name = 'LfsPointerFile';
    }
}

/**
 * Position and totality: the body opens with the version line and is short enough to hold
 * nothing else. A file that quotes the line inside longer content is not a pointer.
 *
 * `head` is the first bytes as text; `total` is the whole body's length.
 */
function lfsPointer(head: string, total: number): LfsPointer | null {
    if (total > LFS_MAX_BYTES) {
        return null;
    }
    const lines = head.split('\n').map(line => line.trim());
    if (!LFS_VERSIONS.includes(lines[0])) {
        return null;
    }
    // Both are required by the spec, and both are checked: a short document whose first
    // line happens to be the version string is a document, and refusing to copy one is
    // the same wrongness pointing the other way.
    const oid = value(lines, 'oid');
    const size = value(lines, 'size');
    if (!OID.test(oid) || !SIZE.test(size)) {
        return null;
    }
    return { oid, size: Number(size) };
}

const OID = /^[a-z0-9]+:[0-9a-f]+$/;
const SIZE = /^[0-9]+$/;

function value(lines: string[], field: string): string {
    return lines.find(line => line.startsWith(field + ' '))?.slice(field.length + 1) ?? '';
}

function lfsRefusal(pointer: LfsPointer): string {
    // Naming both sizes on purpose: the row beside this shows the pointer's size, because
    // that is what the repository holds and what the listing reports.
    return 'This file is stored in Git LFS. The repository holds only a small pointer to it'
        + `${realSize(pointer)}, and GitHub does not serve the content here.`
        + ' Copying it would produce a file holding none of the data.';
}

/** Empty when the pointer carried no usable size, rather than claiming zero bytes. */
function realSize(pointer: LfsPointer): string {
    return pointer.size > 0 ? `, not the ${formatSize(pointer.size)} file itself` : '';
}

function lfsExplanation(pointer: LfsPointer): string {
    return 'This file is stored in Git LFS.\n\n'
        + 'The repository holds a pointer to it rather than the content:\n'
        + `    ${pointer.oid}\n`
        + `    ${formatSize(pointer.size)}\n`;
}

const SIZE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];

function formatSize(bytes: number): string {
    let size = bytes;
    let unit = 0;
    while (size >= 1024 && unit < SIZE_UNITS.length - 1) {
        size /= 1024;
        unit++;
    }
    return `${unit === 0 ? size : size.toFixed(1)} ${SIZE_UNITS[unit]}`;
}

/**
 * A refusal that applies to every request rather than to one of them. Exported because a
 * caller that swallows a per-item failure still has to let this through.
 */
export function refusesEverything(e: unknown): boolean {
    return e instanceof HttpErrorResponse
        && (e.status === 403 || e.status === 429)
        && (Number(e.headers.get('retry-after')) > 0
            || e.headers.get('x-ratelimit-remaining') === '0');
}

function rateLimited(e: unknown): Observable<never> {
    if (!(e instanceof HttpErrorResponse)) {
        return throwError(() => e);
    }
    const waiting = waitMessage(e.status, name => e.headers.get(name));
    return throwError(() => waiting ? new Error(waiting) : e);
}

/** Null when the refusal is not a rate limit, so the caller keeps its own wording. */
function waitMessage(status: number, header: (name: string) => string | null): string | null {
    if (status !== 403 && status !== 429) {
        return null;
    }
    // GitHub's own order: a response carrying both is unspecified.
    const retryAfter = Number(header('retry-after'));
    if (retryAfter > 0) {
        return waitUntil(Date.now() + retryAfter * 1000);
    }
    const reset = Number(header('x-ratelimit-reset'));
    return header('x-ratelimit-remaining') === '0' && reset > 0 ? waitUntil(reset * 1000) : null;
}

// A time rather than a wait, because a transfer that queued makes a duration stale.
function waitUntil(epochMs: number): string {
    // Clamped: a client clock running fast would otherwise name a time already past, and
    // the user retries into the same refusal.
    const at = Math.max(epochMs, Date.now());
    return `GitHub's rate limit has been reached for this connection. `
        + `It allows more requests at ${new Date(at).toLocaleTimeString()}.`;
}
