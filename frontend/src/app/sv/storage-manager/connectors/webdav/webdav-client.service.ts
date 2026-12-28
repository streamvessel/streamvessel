import { Injectable } from '@angular/core';
import { AuthType, createClient, type WebDAVClient } from 'webdav';
import { CredentialsStorageService } from '../../service/credentials-storage.service';
import { HostAccessService } from '../../service/host-access.service';
import { HostGrantDeniedError } from '../../../../service/client-token';
import { WebDavSecretStore } from './webdav-secret.store';
import { WebDavConnection } from '../../service/dto/connection';
import { normaliseBaseUrl } from './webdav-connection.service';
import { davError, encodeDavPath } from './webdav-bytes';
import { installWebDavFetchPolicy } from './webdav-multistatus';
import { userFacing } from '../../../../service/user-facing-error';
import { webDavHost, webDavOrigins } from './webdav-origins';
import { isLocalAddress } from '../../../../utils/local-address';

/** A base URL we will not send Basic credentials to. */
export class InsecureWebDavUrl extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'InsecureWebDavUrl';
        // A record imported from another device reaches the Explorer, not the dialog, and
        // "Could not load this folder." would hide the one thing that explains it.
        userFacing(this);
    }
}

/** What the connect dialog tests with, before any record exists. */
export interface WebDavCandidate {
    baseUrl: string;
    username: string;
    password: string;
}

/**
 * Basic auth puts the password on EVERY request, so plain http is refused unless there is
 * no network in between.
 */
export function assertSecureUrl(url: string): void {
    let parsed: URL;
    try {
        parsed = new URL((url ?? '').trim());
    } catch {
        throw new InsecureWebDavUrl('That does not look like a web address.');
    }
    if (parsed.protocol === 'https:') return;
    if (parsed.protocol !== 'http:') {
        throw new InsecureWebDavUrl('A WebDAV address must start with https:// or http://.');
    }
    if (isLocalAddress(parsed.hostname.toLowerCase())) return;
    throw new InsecureWebDavUrl(
        'Refusing to send your password over plain http. Use https:// — a name like '
        + 'nas.local counts as public here, because only a literal address can be checked.');
}

/**
 * Builds a client per call rather than caching one: the stored secret can change under us,
 * and the host grant can be revoked from Chrome's extensions page at any time, so both are
 * re-checked on every operation. The walk hoists this out of its loop for that reason.
 *
 * Never pass onUploadProgress/onDownloadProgress to anything this returns — declared in
 * webdav's types, implemented in no .js file in either build, so they compile and never fire.
 */
@Injectable({ providedIn: 'root' })
export class WebDavClientService {

    constructor(private credentials: CredentialsStorageService,
                private secrets: WebDavSecretStore,
                private hostAccess: HostAccessService) {
        // Here rather than at module load: the patcher is a page-wide singleton and this is
        // the one place that owns the library, so nothing can build a client without it.
        installWebDavFetchPolicy();
    }

    async forConnection(connectionId: string): Promise<WebDAVClient> {
        const connection = await this.connection(connectionId);
        const secret = await this.secrets.get(connectionId);
        if (!secret) {
            throw new Error(`No password stored for connection '${connectionId}'`);
        }
        return this.forCredentials({
            baseUrl: connection.baseUrl,
            username: connection.username,
            password: secret.password,
        });
    }

    /**
     * The same two checks, from three values in memory. The connect dialog tests with this
     * so that nothing is written before Save: a pending record would surface in the
     * connections list, and a pending secret — the user's ACCOUNT password on Synology and
     * generic servers — is orphaned for good if the page dies before ngOnDestroy.
     */
    async forCredentials(candidate: WebDavCandidate): Promise<WebDAVClient> {
        const baseUrl = normaliseBaseUrl(candidate.baseUrl);
        assertSecureUrl(baseUrl);
        await this.assertGrant(baseUrl);
        return createClient(baseUrl, {
            authType: AuthType.Password,
            username: candidate.username,
            password: candidate.password,
        });
    }

    /**
     * A raw authenticated request against this connection, for file bytes.
     *
     * The library cannot carry them: putFileContents JSON-serialises a File to "{}" and
     * getFileContents buffers. getHeaders() returns the same Authorization the library
     * sends, so this authenticates identically and streams. Uploads pass `method: 'PUT'`,
     * a File body and an AbortSignal through the same door.
     */
    async fetchBytes(connectionId: string, path: string,
                     init: RequestInit = {}): Promise<Response> {
        return (await this.authed(connectionId, path, init)).response;
    }

    /**
     * The same raw authenticated request for a WRITE verb, handing the response back
     * unread so the caller can inspect it.
     *
     * Separate from fetchBytes because its callers MUST look at a 207 — the library does
     * not, so a DELETE the server partly refused reads as a clean success. See
     * refusedMembers.
     *
     * It does NOT skip the landing check. An earlier version did, on the reasoning that
     * "a write legitimately answers 201 with a Location elsewhere" — which is wrong about
     * what `response.url` is. That field is the URL the response finally came FROM, so it
     * moves only on a followed redirect; a 201's `Location` is a header the fetch never
     * follows and leaves it equal to the request URL. Skipping therefore bought nothing
     * for the case it named and permitted the one it did not: see assertAnsweredForItself.
     */
    async send(connectionId: string, path: string, init: RequestInit): Promise<Response> {
        return (await this.authed(connectionId, path, init)).response;
    }

    /**
     * The absolute URL of a path on this connection.
     *
     * Public because COPY and MOVE need one: RFC 4918 § 10.3 makes `Destination` an
     * absolute URI, so the connector cannot build that header out of an id. Sharing this
     * is what keeps the header and the request line from drifting into two spellings.
     */
    async urlFor(connectionId: string, path: string): Promise<string> {
        const connection = await this.connection(connectionId);
        // The join is explicit because normaliseBaseUrl strips the trailing slash and the
        // library's own url-join is not in this path. Today every caller passes a
        // leading-slashed id, so concatenation happens to work; one that does not would
        // silently address /sharedocs/a.txt.
        return normaliseBaseUrl(connection.baseUrl)
            + '/' + encodeDavPath(path.replace(/^\/+/, ''));
    }

    private async authed(connectionId: string, path: string, init: RequestInit):
        Promise<{ url: string; response: Response }> {
        const [client, url] = await Promise.all([
            this.forConnection(connectionId), this.urlFor(connectionId, path),
        ]);
        const response = await fetch(url, {
            ...init,
            // Same reason as the library's own requests, and it must be stated again here
            // because this fetch does not go through the patcher: we supply Basic in the
            // header below, so a 401 must come back as a 401 rather than as the browser's
            // sign-in box or a silent retry under a cached credential. See
            // installWebDavFetchPolicy.
            credentials: 'omit',
            headers: { ...client.getHeaders(), ...(init.headers ?? {}) },
        });
        if (!response.ok) {
            throw davError(response);
        }
        // Every verb, not only the byte reads. A write swallowed by a sign-in page is the
        // worse half of this failure: a read shows the user the wrong thing, a write tells
        // them their file is saved when nothing reached the server.
        assertAnsweredForItself(url, response);
        return { url, response };
    }

    async connection(connectionId: string): Promise<WebDavConnection> {
        const record = await this.credentials.get(connectionId, 'webdav');
        if (!record) {
            throw new Error(`Connection '${connectionId}' is not a WebDAV connection`);
        }
        return record as WebDavConnection;
    }

    /** The grant this connection needs. Kept as a method so callers holding the service
     *  need not reach past it; the logic itself is pure and lives in webdav-origins.ts. */
    originsFor(baseUrl: string): string[] {
        return webDavOrigins(baseUrl);
    }

    /**
     * CHECK-ONLY, and deliberately so.
     *
     * Every operation passes through here, including a listing nobody asked for: a
     * workspace restore lists folders at page load with no user gesture behind it, and
     * chrome.permissions.request needs one. Prompting there opens a modal the user did not
     * ask for and then fails anyway. BucketSelectorComponent settled this case for S3 —
     * check-only on an auto-load, the inline affordance rather than a modal — and offers
     * that affordance for a WebDAV connection too.
     *
     * The prompt therefore belongs to an explicit action: the connect dialog's Test, and
     * the selector's Allow-access button. Both call ensureOrigins themselves.
     */
    private async assertGrant(baseUrl: string): Promise<void> {
        const host = webDavHost(baseUrl);
        if (!await this.hostAccess.originsGranted(this.originsFor(baseUrl))) {
            // Must be this type: AppMessagesService recognises it to say "Allow access to
            // <host> and try again", and the two-pane Explorer replaces anything it does
            // not recognise with the fixed "Could not load this folder."
            throw new HostGrantDeniedError(host);
        }
    }
}

/**
 * A GET for file bytes has exactly one right answer, and `ok` alone does not say it arrived.
 *
 * `fetch` follows redirects by default, so an SSO proxy in front of the server — Authelia,
 * Azure AD App Proxy — whose session has lapsed answers 302 to its login page and then 200
 * text/html. Nothing downstream looks: downloadStream writes that HTML to disk under the
 * user's filename, readFile opens it in the editor as the file's contents, and mediaUrl
 * hands it to the player. Silent wrong content is worse than an error, so this is an error.
 *
 * The comparison is exact on both origin and path, so a redirect that changes EITHER is
 * refused — including http-to-https and a host alias, which sound harmless and are not:
 * Chrome strips Authorization across an origin, so those answer 401 and die above anyway.
 *
 * Known gap: the query is not compared, so a proxy serving its login form at the same path
 * with `?login=1` passes. Closing that would also refuse every server that legitimately
 * redirects to a signed URL, which is why it is recorded rather than tightened blind.
 */
function trimSlash(path: string): string {
    return path.replace(/\/+$/, '');
}

function assertAnsweredForItself(requestedUrl: string, response: Response): void {
    // '' under a stubbed fetch and on an opaque response; there is nothing to compare then.
    if (!response.url) {
        return;
    }
    const requested = new URL(requestedUrl);
    const landed = new URL(response.url);
    // Trailing slash aside: a server may answer a collection request at the other
    // spelling, and MKCOL and a collection DELETE both address one. That is the server
    // naming the same resource, not a different page.
    if (landed.origin === requested.origin
        && trimSlash(landed.pathname) === trimSlash(requested.pathname)) {
        return;
    }
    throw userFacing(Object.assign(
        new Error('The server answered with a different page, which usually means something '
            + 'is asking for a sign-in in front of it. Stream Vessel can only present the '
            + 'user name and password on this connection, so a server behind a separate '
            + 'sign-in page cannot be reached — signing in there in another tab will not '
            + 'help, because that session is never sent.'),
        { status: response.status }));
}
