import { Injectable } from '@angular/core';
import { inferWebDavProvider, serverRootOf, WebDavProviderId } from './webdav-providers';

export interface WebDavProbeResult {
    provider: WebDavProviderId;
    /** Absent is "not known", never "old". */
    version?: string;
    /**
     * DAV compliance class 2, as a HINT only. The OPTIONS behind it is unauthenticated, so
     * a server that protects its root answers 401 with no DAV header and this reads false
     * whatever the server actually supports. Nothing may depend on it being true.
     */
    supportsLocking: boolean;
}

/** status.php's productname, lowercased, to the id it settles. */
const PRODUCTS: Record<string, WebDavProviderId> = { nextcloud: 'nextcloud', owncloud: 'owncloud' };

const TIMEOUT_MS = 8000;

/**
 * Detection tiers 2 and 3. Both are cross-origin, so the caller must already hold a host
 * grant — which is why the connect dialog grants BEFORE it probes. Probing first makes
 * both halves reject with TypeError (an un-granted cross-origin fetch rejects rather than
 * returning an opaque response, because the default mode is 'cors') and silently degrade
 * to the Tier 1 URL guess, leaving these tiers dead code in production.
 *
 * Nothing here can fail a connection. status.php is a known information-disclosure surface
 * that administrators block, and a blocked probe must leave the user able to connect.
 */
@Injectable({ providedIn: 'root' })
export class WebDavProbeService {

    async probe(baseUrl: string): Promise<WebDavProbeResult> {
        const [identity, supportsLocking] = await Promise.all([
            this.identify(baseUrl), this.locking(baseUrl),
        ]);
        return { ...identity, supportsLocking };
    }

    private async identify(baseUrl: string):
        Promise<{ provider: WebDavProviderId; version?: string }> {
        const fallback = { provider: inferWebDavProvider(baseUrl) };
        const root = serverRootOf(baseUrl);
        if (!root) return fallback;
        try {
            const response = await this.request('GET', `${root}/status.php`);
            if (!response.ok) return fallback;
            const body = await response.json() as { productname?: string; version?: string };
            const product = PRODUCTS[(body?.productname ?? '').toLowerCase()];
            // An unrecognised productname says only that this is not one of the two we can
            // name; the URL shape may still know better than 'generic'.
            return product ? { provider: product, version: body.version } : fallback;
        } catch {
            return fallback;
        }
    }

    private async locking(baseUrl: string): Promise<boolean> {
        try {
            const response = await this.request('OPTIONS', baseUrl);
            return (response.headers.get('DAV') ?? '').split(',').map(p => p.trim()).includes('2');
        } catch {
            return false;
        }
    }

    /**
     * `credentials: 'omit'` is not a tidy-up: without it these two requests FREEZE the
     * connect dialog against any server that protects its root — which is every real one.
     *
     * Both are deliberately unauthenticated, so the server answers 401 with a
     * `WWW-Authenticate: Basic` challenge. The extension holds a host grant for that
     * origin, so Chrome treats the response as same-origin rather than CORS-tainted, and
     * a 401 challenge on a credentialled request is exactly the case where the browser
     * opens its OWN native sign-in box and holds the fetch open until it is answered. The
     * user sees a browser credential prompt appear over the app's connect dialog, and the
     * dialog sits on `busy` behind it. Per the Fetch spec that prompt happens only when
     * credentials are included, and omitting them turns the 401 back into an ordinary
     * response these two catch blocks already handle.
     *
     * No route-interception stub can catch a regression here: a fulfilled response is
     * synthesised past the network stack's auth handling, so the prompt never appears.
     * `e2e/specs/webdav/real-server.spec.ts` is the guard, against a server that really
     * sends the challenge.
     */
    private request(method: string, url: string): Promise<Response> {
        return fetch(url, { method, credentials: 'omit', signal: AbortSignal.timeout(TIMEOUT_MS) });
    }
}
