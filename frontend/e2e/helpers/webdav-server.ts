import { WEBDAV_PORT } from '../env';

/**
 * The real Apache `mod_dav` from docker-compose, as the specs address it.
 *
 * Plain HTTP is deliberate and safe in exactly this one place: `assertSecureUrl` admits
 * http to a loopback LITERAL and refuses every public host, so `127.0.0.1` is the one
 * address the connector will talk to without TLS. Do NOT substitute `localhost` — it is a
 * name, not an address, and the check refuses it on purpose.
 */
export const WEBDAV_SERVER = `http://127.0.0.1:${WEBDAV_PORT}`;
export const WEBDAV_SERVER_USER = 'alice';
export const WEBDAV_SERVER_PASSWORD = 'e2e-app-password';

const AUTH = 'Basic ' + Buffer.from(
    `${WEBDAV_SERVER_USER}:${WEBDAV_SERVER_PASSWORD}`).toString('base64');

/** One request to the share, from Node rather than the browser. */
async function dav(method: string, path: string, init: RequestInit = {}): Promise<Response> {
    return fetch(`${WEBDAV_SERVER}/${encodePath(path)}`, {
        ...init,
        method,
        headers: { Authorization: AUTH, ...(init.headers ?? {}) },
    });
}

/** Per segment, so a seeded name containing a slash cannot become two path segments. */
function encodePath(path: string): string {
    return path.replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/');
}

export interface SeedEntry {
    /** Share-relative. A trailing slash makes it a collection. */
    path: string;
    /** File bodies only; a collection ignores it. */
    body?: string;
}

/**
 * Empties the share and writes `entries` into it, parents first.
 *
 * Runs per spec file rather than once per suite: these tests WRITE, so one leaving a
 * folder behind would decide whether the next one's create or delete passes. Doing the
 * reset over WebDAV rather than `docker exec` keeps the seeding honest — if the server cannot be written to, seeding fails loudly here rather than
 * surfacing as a mystery assertion three tests later.
 */
export async function seedWebDavShare(entries: SeedEntry[]): Promise<void> {
    await clearWebDavShare();
    // Shortest first: MKCOL answers 409 when the parent does not exist yet, so
    // 'a/b/' must not be attempted before 'a/'.
    for (const entry of [...entries].sort((x, y) => x.path.length - y.path.length)) {
        const response = entry.path.endsWith('/')
            ? await dav('MKCOL', entry.path)
            : await dav('PUT', entry.path, { body: entry.body ?? '' });
        if (!response.ok) {
            throw new Error(
                `Could not seed '${entry.path}': ${response.status} ${response.statusText}`);
        }
    }
}

/**
 * Blocks until the container answers HTTP, or gives up with a message that says where to look.
 *
 * The compose service deliberately has no healthcheck — see the comment there — so this is
 * what `up -d --wait` does not do. "Answers at all" is the bar on purpose: a 401 means Apache
 * is serving and the credential is wrong, which is a seeding failure worth reporting with its
 * own status rather than hiding behind a timeout.
 */
export async function waitForWebDav(timeoutMs = 60_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    let lastError = 'no attempt was made';
    for (;;) {
        try {
            await dav('OPTIONS', '');
            return;
        } catch (err) {
            lastError = err instanceof Error ? err.message : String(err);
        }
        if (Date.now() >= deadline) {
            throw new Error(
                `${WEBDAV_SERVER} did not answer within ${timeoutMs}ms (${lastError}). `
                + 'Is the webdav container up? `pnpm exec tsx e2e/compose.ts logs webdav`.');
        }
        await new Promise(resolve => setTimeout(resolve, 500));
    }
}

/** Everything at the share root, gone. Used between spec files and by the seeder. */
export async function clearWebDavShare(): Promise<void> {
    for (const href of await topLevelHrefs()) {
        const response = await dav('DELETE', href);
        // 404: something else removed it between the listing and now. Not a failure.
        if (!response.ok && response.status !== 404) {
            throw new Error(
                `Could not clear '${href}': ${response.status} ${response.statusText}`);
        }
    }
}

/** What the share holds at its top level, share-relative, the collection itself excluded. */
export async function topLevelHrefs(): Promise<string[]> {
    const response = await dav('PROPFIND', '', { headers: { Depth: '1' } });
    if (!response.ok) {
        throw new Error(`Could not read the share: ${response.status} ${response.statusText}`);
    }
    const body = await response.text();
    return [...body.matchAll(/<[^>]*href>([^<]*)<\/[^>]*href>/gi)]
        .map(match => decodeURIComponent(match[1]))
        .map(href => href.replace(/^\/+/, ''))
        // The first row answers for the share root itself, which is not a member of it.
        .filter(Boolean);
}

/** Reads a file back, for asserting what an upload or a text edit actually wrote. */
export async function readWebDavFile(path: string): Promise<string> {
    const response = await dav('GET', path);
    if (!response.ok) {
        throw new Error(`Could not read '${path}': ${response.status} ${response.statusText}`);
    }
    return response.text();
}

/** True when the path is there at all — what a delete spec asserts the absence of. */
export async function webDavExists(path: string): Promise<boolean> {
    return (await dav('HEAD', path)).ok;
}
