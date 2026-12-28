import type { BrowserContext, Route } from '@playwright/test';

/** The host the suite's WebDAV server answers on. A non-resolvable TLD, so nothing
 *  escapes to the real internet even if an interception is ever missed. */
export const WEBDAV_HOST = 'https://dav.e2e.test';
export const WEBDAV_BASE = `${WEBDAV_HOST}/remote.php/dav/files/alice`;
export const WEBDAV_USER = 'alice';
export const WEBDAV_PASSWORD = 'e2e-app-password';

export interface WebDavEntry {
    /** Base-relative, folders trailing-slashed — the id spelling the connector uses. */
    path: string;
    isFolder: boolean;
    size?: number;
}

/**
 * Everything the stub answers with. One plain object, so a test says "no status.php" or
 * "an empty folder" by assigning rather than needing its own stub.
 */
export interface WebDavStubState {
    entries: WebDavEntry[];
    fileContent: string;
    /** Null makes status.php 404, which is what an administrator who blocks it produces. */
    status: { productname: string; version: string } | null;
    /** The DAV compliance header OPTIONS answers with. */
    dav: string;
    /**
     * Credentials the stub accepts. Anything else gets a 401 with a Basic challenge —
     * which is what makes a browse pass evidence that the client authenticated, rather
     * than evidence that it rendered this object's `entries`.
     */
    credentials: { username: string; password: string } | null;
    /**
     * Nextcloud's Login Flow v2. `offered: false` answers the start with 404, which is
     * what ownCloud and a locked-down Nextcloud do. `approved` is the user having clicked
     * Grant on their server: until then the poll answers 404, as Nextcloud's does.
     *
     * A stub rather than the real server because Apache mod_dav has no login flow at all —
     * this is one of the shapes the real-server suite cannot produce.
     */
    loginFlow: { offered: boolean; approved: boolean };
}

export interface WebDavStub {
    state: WebDavStubState;
    /** Method and path of everything the app asked for, in order. */
    requests: { method: string; path: string }[];
}

export function defaultWebDavStubState(): WebDavStubState {
    return {
        entries: [
            { path: 'docs/', isFolder: true },
            { path: 'notes.txt', isFolder: false, size: 12 },
        ],
        fileContent: 'hello webdav',
        status: { productname: 'Nextcloud', version: '29.0.4' },
        dav: '1, 2, 3',
        credentials: { username: WEBDAV_USER, password: WEBDAV_PASSWORD },
        loginFlow: { offered: true, approved: false },
    };
}

/** Where the stub's sign-in page lives — the URL the dialog opens. */
export const WEBDAV_LOGIN_PAGE = `${WEBDAV_HOST}/login/v2/flow/e2e`;

const BASE_PATH = '/remote.php/dav/files/alice';

/** Hrefs are absolute from the domain root and percent-encoded, as Nextcloud sends them. */
function multistatus(collection: string, entries: WebDavEntry[]): string {
    const href = (p: string) =>
        `${BASE_PATH}/${p}`.replace(/\/+/g, '/').split('/').map(encodeURIComponent).join('/')
            .replace(/%2F/g, '/');
    const row = (path: string, isFolder: boolean, size?: number) => `
 <d:response>
  <d:href>${href(path)}</d:href>
  <d:propstat><d:prop>
    <d:getlastmodified>Mon, 15 Sep 2026 10:00:00 GMT</d:getlastmodified>
    ${isFolder
        ? '<d:resourcetype><d:collection/></d:resourcetype>'
        : `<d:getcontentlength>${size ?? 0}</d:getcontentlength><d:resourcetype/>`}
  </d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>
 </d:response>`;
    // The collection answers for itself first — which the library then filters out, and
    // the connector replaces with one of its own.
    const children = entries
        .filter(e => e.path.startsWith(collection) && e.path !== collection)
        .filter(e => !e.path.slice(collection.length).replace(/\/$/, '').includes('/'))
        .map(e => row(e.path, e.isFolder, e.size));
    return `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:">${row(collection, true)}${children.join('')}
</d:multistatus>`;
}

export async function installWebDavStub(context: BrowserContext, stub: WebDavStub): Promise<void> {

    await context.route(`${WEBDAV_HOST}/**`, async (route: Route) => {
        const request = route.request();
        const method = request.method();
        const path = decodeURIComponent(new URL(request.url()).pathname);
        stub.requests.push({ method, path });

        if (path.endsWith('/status.php')) {
            return stub.state.status
                ? route.fulfill({ status: 200, contentType: 'application/json',
                                  body: JSON.stringify({ installed: true, ...stub.state.status }) })
                : route.fulfill({ status: 404, body: 'Not Found' });
        }

        // The login flow is unauthenticated by design: it is how a client that has no
        // credential yet comes to have one.
        if (method === 'POST' && path === '/index.php/login/v2') {
            return stub.state.loginFlow.offered
                ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
                    poll: { token: 'e2e-ticket', endpoint: `${WEBDAV_HOST}/login/v2/poll` },
                    login: WEBDAV_LOGIN_PAGE,
                }) })
                : route.fulfill({ status: 404, body: 'Not Found' });
        }
        if (method === 'POST' && path === '/login/v2/poll') {
            return stub.state.loginFlow.approved
                ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
                    server: WEBDAV_HOST, loginName: WEBDAV_USER, appPassword: WEBDAV_PASSWORD,
                }) })
                : route.fulfill({ status: 404, body: 'Not Found' });
        }
        if (method === 'GET' && path === new URL(WEBDAV_LOGIN_PAGE).pathname) {
            return route.fulfill({ status: 200, contentType: 'text/html',
                                   body: '<!doctype html><title>Sign in</title><p>e2e sign-in page</p>' });
        }

        // Unauthenticated on purpose, like a real server's: the probe reads the compliance
        // header off a root that may well refuse to be listed.
        if (method === 'OPTIONS') {
            return route.fulfill({ status: 200, headers: { DAV: stub.state.dav }, body: '' });
        }

        if (!authorised(stub, request.headers()['authorization'])) {
            return route.fulfill({
                status: 401, headers: { 'WWW-Authenticate': 'Basic realm="e2e"' }, body: '',
            });
        }

        // Not a fallback to the root: a request outside the base collection is the
        // double-prefix bug, and answering it with the root listing is how that bug passes.
        if (!path.startsWith(BASE_PATH)) {
            return route.fulfill({ status: 404, body: 'Not Found' });
        }
        const collection = path.slice(BASE_PATH.length).replace(/^\/+/, '');

        if (method === 'PROPFIND') {
            if (collection && !stub.state.entries.some(e => e.path === collection)) {
                return route.fulfill({ status: 404, body: 'Not Found' });
            }
            return route.fulfill({
                status: 207, contentType: 'application/xml; charset=utf-8',
                body: multistatus(collection, stub.state.entries),
            });
        }

        if (method === 'GET') {
            const entry = stub.state.entries.find(e => e.path === collection);
            if (!entry || entry.isFolder) {
                return route.fulfill({ status: 404, body: 'Not Found' });
            }
            return route.fulfill({ status: 200, contentType: 'text/plain',
                                   body: stub.state.fileContent });
        }

        // The stub is read-only; specs that write use the real server. 405 makes a stray
        // write fail loudly.
        return route.fulfill({ status: 405, body: 'Method Not Allowed' });
    });
}

/** Basic, and only Basic: AuthType.Password sends no other scheme. */
function authorised(stub: WebDavStub, header?: string): boolean {
    const wanted = stub.state.credentials;
    if (!wanted) {
        return true;
    }
    if (!header?.startsWith('Basic ')) {
        return false;
    }
    return atob(header.slice('Basic '.length)) === `${wanted.username}:${wanted.password}`;
}

/** Verbs a read-only connector must never send. */
export const MUTATING_VERBS = ['PUT', 'DELETE', 'MKCOL', 'COPY', 'MOVE', 'PROPPATCH', 'POST'];
