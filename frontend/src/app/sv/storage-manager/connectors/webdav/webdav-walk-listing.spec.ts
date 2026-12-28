import type { MockedObject } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { lastValueFrom, toArray } from 'rxjs';
import type { FileStat } from 'webdav';
import { WebDavConnector } from './webdav.connector';
import { WebDavClientService } from './webdav-client.service';
import { ConnectionScope } from '../../common/connection-scope';
import { MAX_COLLECTIONS } from '../../common/walk-resume-points';
import { spyObj } from '../../../../../testing/spy-obj';

describe('WebDavConnector.listPaged walks the tree', () => {
    let client: MockedObject<any>;
    let clients: MockedObject<WebDavClientService>;
    let connector: WebDavConnector;
    let requested: string[];
    const scope: ConnectionScope = { connectionId: 'c1', rootId: '/', connector: 'webdav' };

    const at = (filename: string, isFolder: boolean) => ({
        filename, basename: filename.split('/').filter(Boolean).pop(),
        type: isFolder ? 'directory' : 'file', size: isFolder ? 0 : 5,
        lastmod: '', etag: null, mime: '',
    } as FileStat);

    /** A whole tree, keyed by the path listPaged will request. */
    const serve = (tree: Record<string, FileStat[]>) => client.getDirectoryContents.mockImplementation((path: string) => {
        requested.push(path);
        const found = tree[path];
        if (!found)
            return Promise.reject(Object.assign(new Error('404'), { status: 404 }));
        return Promise.resolve(found);
    });

    beforeEach(() => {
        requested = [];
        client = spyObj<any>('WEBDAVClient', ['getDirectoryContents']);
        clients = spyObj<WebDavClientService>('WebDavClientService', ['forConnection', 'forCredentials', 'connection', 'originsFor']);
        clients.forConnection.mockResolvedValue(client);
        TestBed.configureTestingModule({
            providers: [WebDavConnector, { provide: WebDavClientService, useValue: clients }],
        });
        connector = TestBed.inject(WebDavConnector);
    });

    const TREE: Record<string, FileStat[]> = {
        '/': [at('/a.txt', false), at('/docs', true)],
        '/docs/': [at('/docs/b.txt', false), at('/docs/sub', true)],
        '/docs/sub/': [at('/docs/sub/c.txt', false)],
    };

    // Depth 1 is one level. Folder copy/move and bucket search need the subtree, and a
    // one-level listPaged would copy a folder's immediate children and, on a move,
    // delete the rest.
    it('enumerates every leaf across several pages, then completes', async () => {
        serve(TREE);

        const pages = await lastValueFrom(connector.listPaged(scope, '').pipe(toArray()));

        expect(pages.flatMap(p => p.files.map(f => f.key)))
            .toEqual(['a.txt', 'docs/b.txt', 'docs/sub/c.txt']);
        expect(pages.length).toBe(3);
    });

    // BucketSearchService gates its scan-cost prompt on this being non-null.
    it('carries a token on every page but the last', async () => {
        serve(TREE);

        const pages = await lastValueFrom(connector.listPaged(scope, '').pipe(toArray()));

        expect(pages.slice(0, -1).every(p => p.nextContinuationToken != null)).toBe(true);
        expect(pages[pages.length - 1].nextContinuationToken).toBeUndefined();
    });

    /**
     * The id names the WALK, not a position in it, which is what makes producing a page
     * free. Asserting it here rather than in the resume test because it is the property
     * the whole change exists for: a per-page token meant re-encoding the entire unvisited
     * queue after every collection, quadratic in the number of folders.
     */
    it('carries one id for the whole walk rather than a fresh token per page', async () => {
        serve(TREE);

        const pages = await lastValueFrom(connector.listPaged(scope, '').pipe(toArray()));
        const ids = new Set(pages.slice(0, -1).map(p => p.nextContinuationToken));

        expect(pages.length).toBeGreaterThan(1);
        expect(ids.size).toBe(1);
    });

    it('resumes where a paused scan stopped, without re-requesting a visited collection', async () => {
        serve(TREE);
        // What pausing is: BucketSearchService unsubscribes and keeps the last token.
        const paused = await pauseAfterFirstPage();
        requested = [];

        const rest = await lastValueFrom(connector.listPaged(scope, '', paused!).pipe(toArray()));

        expect(requested).not.toContain('/');
        expect(rest.flatMap(p => p.files.map(f => f.key)))
            .toEqual(['docs/b.txt', 'docs/sub/c.txt']);
    });

    // A walk that ran to the end has nothing left to hand over, and saying so is better
    // than handing back an empty queue: that would complete with zero pages, which
    // BucketSearchService reports as a successful search missing most of the tree.
    it('refuses to resume a walk that already finished', async () => {
        serve(TREE);
        const pages = await lastValueFrom(connector.listPaged(scope, '').pipe(toArray()));
        const spent = pages[0].nextContinuationToken!;

        await expect(lastValueFrom(connector.listPaged(scope, '', spent).pipe(toArray()))).rejects.toThrowError(/resumed/i);
    });

    /**
     * The collection being walked is shifted off the queue BEFORE its request goes out, so
     * a pause that lands mid-request has to put it back or the resume skips it — and with
     * it every folder underneath, silently, in a search that still reports success.
     */
    it('does not lose the folder whose request was in flight when the scan paused', async () => {
        let release: () => void = () => { };
        const held = new Promise<void>(resolve => release = resolve);
        client.getDirectoryContents.mockImplementation(async (path: string) => {
            requested.push(path);
            if (path === '/docs/')
                await held;
            return TREE[path] ?? [];
        });

        let token: string | undefined;
        const sub = connector.listPaged(scope, '').subscribe(p => token = p.nextContinuationToken);
        await new Promise(r => setTimeout(r, 10)); // through '/', into '/docs/'
        sub.unsubscribe();
        release();
        await new Promise(r => setTimeout(r, 10));
        requested = [];

        const rest = await lastValueFrom(connector.listPaged(scope, '', token!).pipe(toArray()));

        expect(requested).toContain('/docs/');
        expect(rest.flatMap(p => p.files.map(f => f.key)))
            .toEqual(['docs/b.txt', 'docs/sub/c.txt']);
    });

    /**
     * The same hole from the other side. `current` is shifted off before its request goes
     * out, and only the RESOLVE path put it back — a request that REJECTS after the pause
     * went to the catch, found `cancelled`, and was swallowed with the collection gone.
     * The socket closing on whatever navigation caused the pause is the ordinary way to
     * get here, and the result was a resumed scan that completed having silently skipped
     * a subtree.
     */
    it('does not lose the folder whose request FAILED after the scan paused', async () => {
        let fail: (e: Error) => void = () => { };
        const held = new Promise<never>((_, reject) => fail = reject);
        // The walk is what handles this rejection; the no-op keeps Jasmine from reporting
        // it as unhandled in the window before the walk reaches the await.
        held.catch(() => { });
        client.getDirectoryContents.mockImplementation(async (path: string) => {
            requested.push(path);
            if (path === '/docs/')
                await held;
            return TREE[path] ?? [];
        });

        let token: string | undefined;
        const sub = connector.listPaged(scope, '').subscribe(p => token = p.nextContinuationToken);
        await new Promise(r => setTimeout(r, 10));
        sub.unsubscribe();
        fail(new Error('socket closed'));
        await new Promise(r => setTimeout(r, 10));
        // The server is reachable again; the resumed walk must ask it for what the failed
        // request never delivered. Without this the stub fails '/docs/' a second time and
        // the test measures the stub rather than the resume.
        serve(TREE);
        requested = [];

        const rest = await lastValueFrom(connector.listPaged(scope, '', token!).pipe(toArray()));

        expect(requested).toContain('/docs/');
        expect(rest.flatMap(p => p.files.map(f => f.key)))
            .toEqual(['docs/b.txt', 'docs/sub/c.txt']);
    });

    /**
     * A queue holding nothing but collections already walked from another branch is not
     * "more to come": the loop drops them without emitting and the stream completes. Read
     * as a live token it puts a finished scan into the cost prompt, offering the user
     * "keep scanning?" for a scan that has nothing left to scan.
     */
    it('does not advertise more pages when the queue holds only visited folders', async () => {
        serve({
            '/': [at('/a', true), at('/b', true)],
            '/a/': [at('/shared', true)],
            '/b/': [at('/shared', true)],
            '/shared/': [at('/shared/x.txt', false)],
        });

        const pages = await lastValueFrom(connector.listPaged(scope, '').pipe(toArray()));

        expect(pages[pages.length - 1].nextContinuationToken).toBeUndefined();
    });

    /**
     * `visited` used to be per-subscription while the queue was carried over, so a pause
     * between two branches that share a collection made the resumed walk list it again —
     * and BucketSearchService concatenates pages without de-duplicating, so its files
     * appeared twice in the results.
     */
    it('does not re-walk a shared folder after a resume', async () => {
        serve({
            '/': [at('/a', true), at('/b', true)],
            '/a/': [at('/shared', true)],
            '/b/': [at('/shared', true)],
            '/shared/': [at('/shared/x.txt', false)],
        });

        // Pause once '/shared/' has been walked from '/a/', leaving '/b/' queued.
        let token: string | undefined;
        let pages = 0;
        await new Promise<void>(resolve => {
            const sub = connector.listPaged(scope, '').subscribe(page => {
                token = page.nextContinuationToken;
                if (++pages === 3) {
                    sub.unsubscribe();
                    resolve();
                }
            });
        });
        requested = [];

        const rest = await lastValueFrom(connector.listPaged(scope, '', token!).pipe(toArray()));

        expect(requested).not.toContain('/shared/');
        expect(rest.flatMap(p => p.files.map(f => f.key))).toEqual([]);
    });

    it('emits one empty page for an empty folder, then completes', async () => {
        serve({ '/': [] });

        const pages = await lastValueFrom(connector.listPaged(scope, '').pipe(toArray()));

        expect(pages.length).toBe(1);
        expect(pages[0].files).toEqual([]);
        expect(pages[0].nextContinuationToken).toBeUndefined();
    });

    it('descends into a folder whose only child is an empty folder', async () => {
        serve({ '/': [at('/outer', true)], '/outer/': [at('/outer/inner', true)],
            '/outer/inner/': [] });

        const pages = await lastValueFrom(connector.listPaged(scope, '').pipe(toArray()));

        expect(pages.length).toBe(3);
        expect(pages.flatMap(p => p.files)).toEqual([]);
    });

    // toS3Objects already drops a folder that reports ITSELF, so that is not what the
    // visited set is for. This is: one collection reachable by two routes — a bind mount,
    // or a server listing the same folder under two parents — walked once, not twice.
    it('walks a collection reachable from two branches only once', async () => {
        serve({
            '/': [at('/a', true), at('/b', true)],
            '/a/': [at('/shared', true)],
            '/b/': [at('/shared', true)],
            '/shared/': [at('/shared/x.txt', false)],
        });

        const pages = await lastValueFrom(connector.listPaged(scope, '').pipe(toArray()));

        expect(requested.filter(p => p === '/shared/').length).toBe(1);
        expect(pages.flatMap(p => p.files.map(f => f.key))).toEqual(['shared/x.txt']);
    });

    // A symlink pointing at an ancestor makes the server report an endlessly deeper path,
    // and every one of those keys is DISTINCT — no visited set can catch it. Only the cap
    // stops the walk, and without it this test would run until the tab died.
    it('gives up rather than descending forever into a self-referential symlink', async () => {
        client.getDirectoryContents.mockImplementation((path: string) => {
            requested.push(path);
            return Promise.resolve([at(`${path}deeper`, true)]);
        });

        const error: any = await lastValueFrom(connector.listPaged(scope, '').pipe(toArray())).catch(e => e);

        expect(error.name).toBe('WebDavWalkTooLarge');
        expect(requested.length).toBe(MAX_COLLECTIONS);
    });

    it('errors the stream when a PROPFIND fails mid-walk', async () => {
        serve({ '/': [at('/a.txt', false), at('/gone', true)] });

        await expect(lastValueFrom(connector.listPaged(scope, '').pipe(toArray()))).rejects.toThrow();
    });

    // Inside the loop this is a grant check, a credential read and a client construction
    // per PROPFIND — three IPC round-trips and one password read per folder.
    it('builds the client once per subscription, not once per collection', async () => {
        serve(TREE);

        await lastValueFrom(connector.listPaged(scope, '').pipe(toArray()));

        expect(clients.forConnection).toHaveBeenCalledTimes(1);
    });

    /**
     * Depth-first is not a preference: the continuation token carries the collections still
     * to visit, and a resumed scan re-walks whatever is left in it. Finishing a subtree
     * before starting the next sibling keeps that remainder small. Breadth-first passes
     * every other test in this file — the trees elsewhere are too shallow to tell them
     * apart — so this one needs a branch with a grandchild.
     */
    it('finishes a subtree before it starts the next sibling', async () => {
        serve({
            '/': [at('/a', true), at('/b', true)],
            '/a/': [at('/a/x', true)],
            '/a/x/': [at('/a/x/deep.txt', false)],
            '/b/': [at('/b/y.txt', false)],
        });

        await lastValueFrom(connector.listPaged(scope, '').pipe(toArray()));

        expect(requested).toEqual(['/', '/a/', '/a/x/', '/b/']);
    });

    /**
     * An abandoned bucket search must stop asking. The teardown stops the NEXT request, not
     * the one in flight — the library takes no AbortSignal on a listing — so the assertion
     * is that the walk does not continue past the collection it was already fetching.
     */
    it('stops walking when its subscriber goes away', async () => {
        serve(TREE);
        let pages = 0;

        const sub = connector.listPaged(scope, '').subscribe(() => {
            pages++;
            sub.unsubscribe();
        });
        // Long enough for every remaining collection in TREE to have been walked.
        await new Promise(resolve => setTimeout(resolve, 20));

        expect(pages).toBe(1);
        expect(requested).toEqual(['/']);
    });

    // list() prepends a marker keyed at the collection being walked; here it would be
    // re-queued as its own child, and at the root its key is '' — a nameless file row.
    it('emits no marker row among the files', async () => {
        serve(TREE);

        const pages = await lastValueFrom(connector.listPaged(scope, '').pipe(toArray()));

        expect(pages.flatMap(p => p.files).some(f => f.key === '')).toBe(false);
    });

    /** Drives the walk one page in, then unsubscribes — BucketSearchService's pause. */
    async function pauseAfterFirstPage(): Promise<string | undefined> {
        let token: string | undefined;
        let pages = 0;
        const sub = connector.listPaged(scope, '').subscribe(page => {
            token = page.nextContinuationToken;
            if (++pages === 1)
                sub.unsubscribe();
        });
        await new Promise(resolve => setTimeout(resolve, 10));
        sub.unsubscribe();
        return token;
    }
});
