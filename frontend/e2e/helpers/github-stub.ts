import type { BrowserContext, Route } from '@playwright/test';

/**
 * Everything the stub will answer with. One plain object so a test can say "no
 * installations" or "a second branch" by assigning, rather than needing its own stub.
 */
export interface GitHubStubState {
    login: string;
    /** Empty means signed in with the app installed nowhere — the org-approval state. */
    repositories: string[];
    defaultBranch: string;
    branches: string[];
    /** Per branch, so a read pinned to one branch cannot pass by looking right. */
    files: Record<string, { path: string; size: number }[]>;
    fileContent: string;
    /** Consulted before `fileContent`, keyed by repository-relative path. */
    fileContents: Record<string, string>;
    releases: { id: number; tag: string; name: string; assets: string[] }[];
    artifacts: { id: number; name: string; size: number; expired: boolean; runId: number }[];
    /** The label is `name #run_number`, so both are needed or it reads 'CI #undefined'. */
    runs: { id: number; name: string; runNumber: number }[];
    /** Exchanges answered `authorization_pending` before the token is handed over. */
    pendingPolls: number;
}

export interface GitHubStub {
    state: GitHubStubState;
    /** Method and path of everything the app asked for, in order. */
    requests: { method: string; path: string }[];
    /** Lives here, not in the route closure: the routes are installed once per worker
     *  and a counter that survived a test would stop the next one ever polling twice. */
    polls: number;
}

export const STUB_USER_CODE = 'WDJB-MJHT';
export const STUB_ACCESS_TOKEN = 'gho_e2e_token';
/** Matches the placeholder in environment.extension-e2e.ts. */
export const STUB_CLIENT_ID = 'e2e-client-id';
const INSTALLATION_ID = 4242;
const DEVICE_CODE = 'dc-e2e';

export function defaultGitHubStubState(): GitHubStubState {
    return {
        login: 'octocat',
        repositories: ['octocat/hello-world', 'acme/build-artifacts'],
        defaultBranch: 'main',
        branches: ['release/2.1', 'main', 'docs'],
        files: {
            main: [
                { path: 'README.md', size: 120 },
                { path: 'src/app.ts', size: 340 },
                { path: 'src/deep/nested.ts', size: 88 },
            ],
            docs: [{ path: 'GUIDE.md', size: 64 }],
            'release/2.1': [{ path: 'CHANGELOG.md', size: 200 }],
        },
        fileContent: '# hello world\n',
        fileContents: {},
        releases: [{ id: 901, tag: 'v1.0.0', name: 'First release', assets: ['app.zip'] }],
        artifacts: [
            { id: 11, name: 'build-log', size: 2048, expired: false, runId: 77 },
            { id: 12, name: 'old-coverage', size: 4096, expired: true, runId: 77 },
        ],
        runs: [{ id: 77, name: 'CI', runNumber: 42 }],
        pendingPolls: 1,
    };
}

/**
 * Interception rather than a DNS map: GitHub is https-only, and fulfilling a route needs
 * no certificate for it. Installed once per worker context, which outlives a test — the
 * state object is what a test resets.
 *
 * It refuses the way GitHub refuses. A stub that answers the same whatever it is asked
 * cannot tell a working request from a broken one: dropping the bearer token, or the
 * header that makes github.com speak JSON, would leave every spec green and nobody able
 * to sign in.
 */
export async function installGitHubStub(context: BrowserContext, stub: GitHubStub): Promise<void> {

    const json = (route: Route, body: unknown, status = 200) => route.fulfill({
        status,
        contentType: 'application/json',
        body: JSON.stringify(body),
    });

    await context.route(/^https:\/\/github\.com\/login\//, async route => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        stub.requests.push({ method: request.method(), path });

        // github.com answers form-encoded unless asked for JSON, and HttpClient cannot
        // read that. The header has to stay safelisted too, or it triggers a preflight
        // github.com refuses.
        if (!(request.headers()['accept'] ?? '').includes('application/json')) {
            return route.fulfill({
                status: 200,
                contentType: 'application/x-www-form-urlencoded',
                body: 'error=stub_was_not_asked_for_json',
            });
        }

        const form = new URLSearchParams(request.postData() ?? '');
        if (form.get('client_id') !== STUB_CLIENT_ID) {
            return json(route, { error: 'incorrect_client_credentials' });
        }

        if (path === '/login/device/code') {
            return json(route, {
                device_code: DEVICE_CODE,
                user_code: STUB_USER_CODE,
                verification_uri: 'https://github.com/login/device',
                expires_in: 900,
                // Not GitHub's five-second minimum: the poll waits a whole interval
                // before its first exchange, so this is test wall-clock twice over.
                interval: 1,
            });
        }
        if (path !== '/login/oauth/access_token') {
            return json(route, { error: 'not_found' }, 404);
        }
        if (form.get('device_code') !== DEVICE_CODE
            || form.get('grant_type') !== 'urn:ietf:params:oauth:grant-type:device_code') {
            return json(route, { error: 'unsupported_grant_type' });
        }
        // A refusal is HTTP 200 with an `error` field, never an error status.
        if (stub.polls++ < stub.state.pendingPolls) {
            return json(route, { error: 'authorization_pending' });
        }
        return json(route, { access_token: STUB_ACCESS_TOKEN, token_type: 'bearer' });
    });

    await context.route(/^https:\/\/api\.github\.com\//, async route => {
        const request = route.request();
        const url = new URL(request.url());
        const path = url.pathname;
        stub.requests.push({ method: request.method(), path });
        const s = stub.state;

        if (request.headers()['authorization'] !== `Bearer ${STUB_ACCESS_TOKEN}`) {
            return json(route, { message: 'Bad credentials' }, 401);
        }

        if (path === '/user') {
            return json(route, { login: s.login });
        }
        if (path === '/user/installations') {
            return json(route, {
                total_count: s.repositories.length > 0 ? 1 : 0,
                installations: s.repositories.length > 0 ? [{ id: INSTALLATION_ID }] : [],
            });
        }
        if (path === `/user/installations/${INSTALLATION_ID}/repositories`) {
            return json(route, {
                total_count: s.repositories.length,
                repositories: s.repositories.map(full_name => ({ full_name })),
            });
        }

        // Checked rather than discarded: a read that lost track of which repository it
        // was in would otherwise be answered as though it were right.
        const repo = path.match(/^\/repos\/([^/]+\/[^/]+)(\/.*)?$/);
        if (repo && s.repositories.includes(repo[1])) {
            return repoRoute(route, json, s, repo[2] ?? '', url);
        }
        // Loud, not empty: an unmodelled path answered `{}` renders as a folder with
        // nothing in it, and a drained read walks a hundred pages before saying so.
        return json(route, { message: 'Not Found' }, 404);
    });
}

type Json = (route: Route, body: unknown, status?: number) => Promise<void>;
type Files = { path: string; size: number }[];

function repoRoute(route: Route, json: Json, s: GitHubStubState, rest: string, url: URL): Promise<void> {
    if (rest === '') {
        return json(route, { default_branch: s.defaultBranch });
    }
    if (rest === '/branches') {
        return json(route, s.branches.map(name => ({ name, commit: { sha: shaOf(name) } })));
    }
    if (rest.startsWith('/git/trees/')) {
        const branch = s.branches.find(b => shaOf(b) === rest.slice('/git/trees/'.length));
        if (!branch) {
            return json(route, { message: 'Not Found' }, 404);
        }
        const files = s.files[branch] ?? [];
        return json(route, {
            sha: shaOf(branch),
            // False on purpose: truncated turns one recursive read into a request per
            // level, which is a different path from the one under test.
            truncated: false,
            // Honoured, not assumed. Without the flag GitHub answers one level of bare
            // names, which is what a caller that dropped it would have to cope with.
            tree: url.searchParams.get('recursive') === '1' ? recursiveTree(files) : topLevel(files),
        });
    }
    if (rest.startsWith('/contents/')) {
        // Each segment is percent-encoded by the caller, so the key has to be decoded back.
        const at = rest.slice('/contents/'.length).split('/').map(decodeURIComponent).join('/');
        return route.fulfill({
            status: 200, contentType: 'text/plain',
            body: s.fileContents[at] ?? s.fileContent,
        });
    }
    if (rest === '/releases') {
        return json(route, s.releases.map(releaseBody));
    }
    if (rest.startsWith('/releases/')) {
        const found = s.releases.find(r => r.id === Number(rest.slice('/releases/'.length)));
        return found ? json(route, releaseBody(found)) : json(route, { message: 'Not Found' }, 404);
    }
    if (rest === '/actions/artifacts') {
        return json(route, { total_count: s.artifacts.length, artifacts: s.artifacts.map(artifactBody) });
    }
    if (rest === '/actions/runs') {
        // Read over a fixed two-page range rather than drained, so page 2 is always
        // asked for and must answer.
        const runs = Number(url.searchParams.get('page') ?? '1') === 1 ? s.runs : [];
        return json(route, {
            total_count: s.runs.length,
            workflow_runs: runs.map(r => ({ id: r.id, name: r.name, run_number: r.runNumber })),
        });
    }
    const runArtifacts = rest.match(/^\/actions\/runs\/(\d+)\/artifacts$/);
    if (runArtifacts) {
        const mine = s.artifacts.filter(a => a.runId === Number(runArtifacts[1]));
        return json(route, { total_count: mine.length, artifacts: mine.map(artifactBody) });
    }
    return json(route, { message: 'Not Found' }, 404);
}

/**
 * A recursive tree carries an entry for every folder as well as every file — they are not
 * inferred from the paths, and a listing built from blobs alone shows nothing but the
 * files at the top level.
 */
function recursiveTree(files: Files) {
    const folders = new Set<string>();
    for (const { path } of files) {
        const parts = path.split('/');
        for (let i = 1; i < parts.length; i++) {
            folders.add(parts.slice(0, i).join('/'));
        }
    }
    return [
        ...[...folders].map(path => ({ path, type: 'tree', sha: `tree-${path}` })),
        ...files.map(f => ({ path: f.path, type: 'blob', size: f.size, sha: `blob-${f.path}` })),
    ];
}

/** What GitHub answers without `recursive=1`: one level, named rather than pathed. */
function topLevel(files: Files) {
    const seen = new Map<string, { path: string; type: string; sha: string; size?: number }>();
    for (const { path, size } of files) {
        const [head, ...rest] = path.split('/');
        seen.set(head, rest.length > 0
            ? { path: head, type: 'tree', sha: `tree-${head}` }
            : { path: head, type: 'blob', sha: `blob-${head}`, size });
    }
    return [...seen.values()];
}

function releaseBody(r: GitHubStubState['releases'][number]) {
    return {
        id: r.id,
        tag_name: r.tag,
        name: r.name,
        draft: false,
        prerelease: false,
        published_at: '2026-01-02T03:04:05Z',
        assets: r.assets.map((name, i) => ({
            id: r.id * 10 + i,
            name,
            size: 1024,
            updated_at: '2026-01-02T03:04:05Z',
        })),
    };
}

function artifactBody(a: GitHubStubState['artifacts'][number]) {
    return {
        id: a.id,
        name: a.name,
        size_in_bytes: a.size,
        expired: a.expired,
        created_at: '2026-01-02T03:04:05Z',
        workflow_run: { id: a.runId },
    };
}

function shaOf(branch: string): string {
    return `sha-${branch.replace(/\//g, '-')}`;
}
