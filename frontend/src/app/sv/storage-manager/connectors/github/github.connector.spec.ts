import type { Mock, MockedObject } from 'vitest';
import { fakeAsync, flushMicrotasks, TestBed } from '@angular/core/testing';
import { firstValueFrom, of, throwError } from 'rxjs';
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { GitHubConnector } from './github.connector';
import { GitHubTokenStore } from './github-token.store';
import { KeyValueStorage } from '../../../../service/runtime/key-value-storage';
import { fakeKeyValueStorage } from '../testing/fake-key-value-storage';
import { UnsupportedByConnector } from '../../service/dto/unsupported-by-connector';
import { SKIP_RETRY } from '../../../../interceptors/http-context-tokens';
import { GitHubBranch, GitHubCodeService, GitHubEntry } from './github-code.service';
import { GitHubReleasesService } from './github-releases.service';
import { GitHubArtifactsService } from './github-artifacts.service';
import { ExplorerItem } from '../../common/explorer-item';
import { defaultOrder } from '../../common/entry-sort';
import { FolderListing } from '../connector';
import { ObjectMetadata } from '../../service/dto/ObjectMetadata';
import { effectiveCapabilities } from '../capabilities';
import { PackagedOriginAccessService } from '../../../../service/packaged-origin-access.service';
import { HostGrantDeniedError } from '../../../../service/client-token';
import { GitHubApiService, LfsPointerFile } from './github-api.service';
import { GitHubNotSignedIn } from './github-token.store';
import { GitHubLfsService } from './github-lfs.service';
import { ListPage } from '../../service/dto/list-page';
import { spyObj } from '../../../../../testing/spy-obj';

const API = 'https://api.github.com';
const INSTALLATIONS = `${API}/user/installations?per_page=100&page=1`;
const reposOf = (id: number, page = 1) => `${API}/user/installations/${id}/repositories?per_page=100&page=${page}`;

const SCOPE = { connectionId: 'c1', rootId: 'octo/site' };

function repos(...names: string[]): {
    repositories: {
        full_name: string;
    }[];
} {
    return { repositories: names.map(full_name => ({ full_name })) };
}

describe('GitHubConnector', () => {

    let connector: GitHubConnector;
    let http: HttpTestingController;
    let store: Record<string, unknown>;
    let code: MockedObject<GitHubCodeService>;
    let releases: MockedObject<GitHubReleasesService>;
    let artifacts: MockedObject<GitHubArtifactsService>;
    let lfs: MockedObject<GitHubLfsService>;
    let ensureOrigins: Mock;
    let pointerAt: Mock;
    let granted: boolean;

    beforeEach(() => {
        granted = true;
        store = { 'GHT_c1': { accessToken: 'gho_1' } };
        const storage = fakeKeyValueStorage(store);
        code = spyObj<GitHubCodeService>('GitHubCodeService', ['branches', 'entries', 'text', 'bytes', 'entry', 'filesUnder', 'item']);
        releases = spyObj<GitHubReleasesService>('GitHubReleasesService', ['releases', 'release']);
        artifacts = spyObj<GitHubArtifactsService>('GitHubArtifactsService', ['runs', 'artifactsOf']);
        lfs = spyObj<GitHubLfsService>('GitHubLfsService', ['downloadHref']);
        ensureOrigins = vi.fn().mockImplementation(() => Promise.resolve(granted));
        TestBed.configureTestingModule({
            imports: [HttpClientTestingModule],
            providers: [
                // Never prompts in a unit test: it short-circuits off the web target.
                { provide: PackagedOriginAccessService, useValue: { ensureOrigins } },
                GitHubTokenStore,
                { provide: KeyValueStorage, useValue: storage },
                { provide: GitHubCodeService, useValue: code },
                { provide: GitHubReleasesService, useValue: releases },
                { provide: GitHubArtifactsService, useValue: artifacts },
                { provide: GitHubLfsService, useValue: lfs },
            ],
        });
        connector = TestBed.inject(GitHubConnector);
        // Default: the blob read finds no pointer, which is every ordinary file.
        pointerAt = vi.spyOn(TestBed.inject(GitHubApiService), 'lfsPointerAt').mockReturnValue(of(null));
        http = TestBed.inject(HttpTestingController);
    });

    afterEach(() => http.verify());

    describe('listRoots', () => {

        it('lists every repository the installations cover', fakeAsync(() => {
            const roots = connector.listRoots('c1');
            const seen: string[][] = [];
            roots.subscribe(r => seen.push(r));
            flushMicrotasks();

            http.expectOne(INSTALLATIONS).flush({ installations: [{ id: 11 }, { id: 22 }] });
            flushMicrotasks();
            http.expectOne(reposOf(11)).flush(repos('octo/site'));
            http.expectOne(reposOf(22)).flush(repos('octo/api'));

            expect(seen[0]).toEqual(['octo/api', 'octo/site']);
        }));

        // Two installations can cover the same repository; the explorer must not show
        // the same root twice.
        it('shows a repository once even when two installations cover it', fakeAsync(() => {
            let roots: string[];
            connector.listRoots('c1').subscribe(r => roots = r);
            flushMicrotasks();

            http.expectOne(INSTALLATIONS).flush({ installations: [{ id: 11 }, { id: 22 }] });
            flushMicrotasks();
            http.expectOne(reposOf(11)).flush(repos('octo/site'));
            http.expectOne(reposOf(22)).flush(repos('octo/site'));

            expect(roots).toEqual(['octo/site']);
        }));

        it('keeps asking while a page comes back full', fakeAsync(() => {
            let roots: string[];
            connector.listRoots('c1').subscribe(r => roots = r);
            flushMicrotasks();

            http.expectOne(INSTALLATIONS).flush({ installations: [{ id: 11 }] });
            flushMicrotasks();
            const first = Array.from({ length: 100 }, (_, i) => `octo/r${String(i).padStart(3, '0')}`);
            http.expectOne(reposOf(11, 1)).flush(repos(...first));
            flushMicrotasks();
            http.expectOne(reposOf(11, 2)).flush(repos('octo/last'));

            expect(roots.length).toBe(101);
            expect(roots).toContain('octo/last');
        }));

        it('answers with nothing when no installation exists', fakeAsync(() => {
            let roots: string[];
            connector.listRoots('c1').subscribe(r => roots = r);
            flushMicrotasks();

            http.expectOne(INSTALLATIONS).flush({ installations: [] });

            expect(roots).toEqual([]);
        }));

        it('sends the stored token and pins the API version', fakeAsync(() => {
            connector.listRoots('c1').subscribe();
            flushMicrotasks();

            const req = http.expectOne(INSTALLATIONS);
            expect(req.request.headers.get('Authorization')).toBe('Bearer gho_1');
            expect(req.request.headers.get('X-GitHub-Api-Version')).toBe('2022-11-28');
            req.flush({ installations: [] });
        }));

        // A revoked host grant or an offline tab arrives as status 0, which the retry
        // interceptor re-sends five times over about half a minute.
        it('opts out of automatic retry', fakeAsync(() => {
            connector.listRoots('c1').subscribe();
            flushMicrotasks();

            const req = http.expectOne(INSTALLATIONS);
            expect(req.request.context.get(SKIP_RETRY)).toBe(true);
            req.flush({ installations: [] });
        }));

        // The token cannot be refreshed, so keeping a refused one makes every later call
        // fail the same way with nothing saying the connection needs signing in again.
        it('forgets a token GitHub refuses', fakeAsync(() => {
            let failure: Error;
            connector.listRoots('c1').subscribe({ error: e => failure = e });
            flushMicrotasks();

            http.expectOne(INSTALLATIONS).flush('', { status: 401, statusText: 'Unauthorized' });
            flushMicrotasks();

            expect(failure.message).toContain('signed in');
            expect(store['GHT_c1']).toBeUndefined();
        }));

        // One suspended installation blanking the list would hide repositories that are
        // perfectly readable.
        it('keeps the repositories of the installations that answered', fakeAsync(() => {
            let roots: string[];
            connector.listRoots('c1').subscribe(r => roots = r);
            flushMicrotasks();

            http.expectOne(INSTALLATIONS).flush({ installations: [{ id: 11 }, { id: 22 }] });
            flushMicrotasks();
            http.expectOne(reposOf(11)).flush(repos('octo/site'));
            http.expectOne(reposOf(22)).flush('', { status: 403, statusText: 'Forbidden' });
            flushMicrotasks();

            expect(roots).toEqual(['octo/site']);
        }));

        // Paging stops when a page comes back short. An endpoint that ignores `page` and
        // keeps answering in full would otherwise request forever with no way to stop it.
        it('stops rather than paging forever', fakeAsync(() => {
            let failure: Error;
            connector.listRoots('c1').subscribe({ error: e => failure = e });
            flushMicrotasks();

            const full = Array.from({ length: 100 }, (_, i) => ({ id: i }));
            for (let page = 1; page <= 100; page++) {
                http.expectOne(`${API}/user/installations?per_page=100&page=${page}`)
                    .flush({ installations: full });
                flushMicrotasks();
            }

            expect(failure.message).toContain('still had more');
        }));

        it('treats an empty body as an empty page', fakeAsync(() => {
            let roots: string[];
            connector.listRoots('c1').subscribe(r => roots = r);
            flushMicrotasks();

            http.expectOne(INSTALLATIONS).flush(null);

            expect(roots).toEqual([]);
        }));

        it('fails when the connection holds no token', fakeAsync(() => {
            let failure: Error;
            connector.listRoots('unknown').subscribe({ error: e => failure = e });
            flushMicrotasks();

            expect(failure.message).toContain('signed in');
            http.expectNone(INSTALLATIONS);
        }));
    });

    describe('the operations it does not serve yet', () => {

        it('refuses rather than answering with something wrong', () => {
            let failure: Error;
            connector.createFolder({ connectionId: 'c1', rootId: 'octo/site' }, 'code/main/', 'x')
                .subscribe({ error: e => failure = e });
            expect(failure instanceof UnsupportedByConnector).toBe(true);
        });

        // The ranks are what keep code first: unranked, the view sorts the three by name
        // and the repository opens on artifacts.
        it('shows the three folders a repository has, ranked so code comes first', () => {
            let rows: ExplorerItem[];
            connector.listItems(SCOPE, '').subscribe(l => rows = l.rows);
            // Through the real comparator: the ranks have to survive a sort, not just exist.
            expect([...rows].sort(defaultOrder).map(r => r.name))
                .toEqual(['code', 'releases', 'artifacts']);
        });

        it('offers copy and download at the connector level, nothing else', () => {
            expect(connector.capabilities().copy).toBe(true);
            expect(connector.capabilities().download).toBe(true);
            expect(connector.capabilities().move).toBe(false);
            expect(connector.capabilities().rename).toBe(false);
            expect(connector.capabilities().editText).toBe(false);
            expect(connector.capabilities().share).toBe('none');
            expect(connector.capabilities().search).toBe('none');
        });
    });

    describe('browsing code', () => {

        function branch(name: string, isDefault = false): GitHubBranch {
            return { name, sha: 's', isDefault };
        }

        function entry(name: string, isFolder: boolean, size?: number): GitHubEntry {
            return { name, path: name, isFolder, size };
        }

        it('shows each branch as a folder', () => {
            code.branches.mockReturnValue(of([branch('main', true), branch('dev')]));
            let rows: ExplorerItem[];
            connector.listItems(SCOPE, 'code/').subscribe(l => rows = l.rows);

            expect(rows.map(r => r.name)).toEqual(['main', 'dev']);
            expect(rows[0].id).toBe('code/main/');
        });

        // Only the default branch is ranked: a long branch list reads better alphabetically
        // than in whatever order GitHub returned it.
        it('ranks the default branch ahead and leaves the rest unranked', () => {
            code.branches.mockReturnValue(of([branch('main', true), branch('docs'), branch('zeta')]));
            let rows: ExplorerItem[];
            connector.listItems(SCOPE, 'code/').subscribe(l => rows = l.rows);

            expect(rows.map(r => r.rank)).toEqual([0, undefined, undefined]);
            expect([...rows].sort(defaultOrder).map(r => r.name)).toEqual(['main', 'docs', 'zeta']);
        });

        it('leaves the files of a branch unranked, so they stay in name order', () => {
            code.entries.mockReturnValue(of([entry('a.ts', false, 12), entry('src', true)]));
            let rows: ExplorerItem[];
            connector.listItems(SCOPE, 'code/main/').subscribe(l => rows = l.rows);

            expect(rows.map(r => r.rank)).toEqual([undefined, undefined]);
        });

        // The branch reaches the id encoded and the display decoded, so the user reads
        // the name they know while the id stays unambiguous.
        it('keeps a slashed branch name out of the id and in the label', () => {
            code.branches.mockReturnValue(of([branch('feature/x')]));
            let rows: ExplorerItem[];
            connector.listItems(SCOPE, 'code/').subscribe(l => rows = l.rows);

            expect(rows[0].id).toBe('code/feature%2Fx/');
            expect(rows[0].name).toBe('feature/x');
            expect(rows[0].displayPath).toBe('code/feature/x');
        });

        it('shows what is in a folder of a branch, folders first', () => {
            code.entries.mockReturnValue(of([entry('a.ts', false, 12), entry('src', true)]));
            let rows: ExplorerItem[];
            connector.listItems(SCOPE, 'code/main/').subscribe(l => rows = l.rows);

            expect(code.entries).toHaveBeenCalledWith('c1', 'octo/site', 'main', '');
            expect(rows.map(r => r.id)).toEqual(['code/main/src/', 'code/main/a.ts']);
            expect(rows[1].extension).toBe('ts');
            expect(rows[1].size).toBe(12);
        });

        it('asks for the folder the id names', () => {
            code.entries.mockReturnValue(of([]));
            connector.listItems(SCOPE, 'code/feature%2Fx/src/').subscribe();

            expect(code.entries).toHaveBeenCalledWith('c1', 'octo/site', 'feature/x', 'src/');
        });

        it('drops files when only folders were asked for', () => {
            code.entries.mockReturnValue(of([entry('src', true), entry('a.ts', false)]));
            let rows: ExplorerItem[];
            connector.listItems(SCOPE, 'code/main/', { foldersOnly: true }).subscribe(l => rows = l.rows);

            expect(rows.map(r => r.name)).toEqual(['src']);
        });

        // A key alone cannot carry a GitHub name: the tree-table splits one to label its
        // rows, and an encoded branch would show as feature%2Fx and address the wrong one.
        // The tree-table builds the names it shows by splitting a key, so a branch called
        // feature/x would render encoded and address the wrong one. This reaches the
        // screen: the toolbar builds capabilities without an item, and a drag consults none.
        it('refuses the listing a view would split into names', () => {
            let failure: Error;
            connector.list(SCOPE, 'code/main/').subscribe({ error: e => failure = e });

            expect(failure instanceof UnsupportedByConnector).toBe(true);
            expect(failure.message).toContain('show a repository in this view');
        });

        // A copy reads keys and never turns one back into a name, so the objection that
        // keeps `list` refused does not reach it.
        it('walks a whole subtree for a folder copy, keys it can fetch', () => {
            code.filesUnder.mockReturnValue(of([
                { name: 'a.ts', path: 'src/a.ts', isFolder: false, size: 10 },
                { name: 'x.ts', path: 'src/deep/x.ts', isFolder: false, size: 20 },
            ]));
            let page: ListPage;

            connector.listPaged(SCOPE, 'code/main/src/').subscribe(p => page = p);

            expect(page.files.map(f => f.key))
                .toEqual(['code/main/src/a.ts', 'code/main/src/deep/x.ts']);
            expect(code.filesUnder).toHaveBeenCalledWith('c1', 'octo/site', 'main', 'src/');
        });

        // Dropping it would end the copy as a success having left a file behind; listed,
        // it fails on its own row and says why.
        it('lists an expired artifact rather than skipping it', () => {
            artifacts.artifactsOf.mockReturnValue(of([
                { id: 1, name: 'dist.zip', size: 4, createdAt: 'T', expired: false },
                { id: 2, name: 'logs.zip', size: 8, createdAt: 'T', expired: true },
            ]));
            let page: ListPage;

            connector.listPaged(SCOPE, 'artifacts/812/').subscribe(p => page = p);

            expect(page.files.map(f => f.key))
                .toEqual(['artifacts/812/dist.zip', 'artifacts/812/logs.zip']);
        });

        it('refuses to copy a whole surface, which is every branch at once', () => {
            let failure: Error;
            connector.listPaged(SCOPE, 'code/').subscribe({ error: e => failure = e });

            expect(failure.message).toContain('open a branch');
        });

        // Without a level on the listing the connection reads as unrestricted, and the
        // Explorer offers Upload and New folder on a connector that refuses both.
        it('says the folder is read-only', () => {
            code.entries.mockReturnValue(of([entry('a.ts', false)]));
            let listing: FolderListing;
            connector.listItems(SCOPE, 'code/main/').subscribe(l => listing = l);

            expect(listing.folderPermission).toBe('READ');
            expect(listing.rows[0].permission).toBe('READ');
        });

        it('addresses a release by the page GitHub gave it, and has none when it cannot be read', () => {
            releases.release.mockReturnValue(of({ id: 7, tag: 'v1', label: 'v1', assets: [],
                htmlUrl: 'https://github.com/octo/app/releases/tag/v1' }));
            let url: string | undefined;
            connector.locationAddresses(SCOPE, 'releases/7/').subscribe(a => url = a?.full.text);
            expect(url).toBe('https://github.com/octo/app/releases/tag/v1');
            expect(releases.release).toHaveBeenCalledWith(SCOPE.connectionId, SCOPE.rootId, 7);

            releases.release.mockReturnValue(throwError(() => new Error('rate limited')));
            let answered = false;
            connector.locationAddresses(SCOPE, 'releases/7/').subscribe(a => { answered = true; url = a?.full.text; });
            expect(answered, 'emits rather than errors').toBe(true);
            expect(url).toBeUndefined();
        });

        // A release is addressed by a number the user has never seen, so the trail has to
        // ask what it is called rather than show the number back to them.
        it('names a release in the trail by its tag', () => {
            releases.release.mockReturnValue(of({ id: 189234011, tag: 'v1.2.3', label: 'v1.2.3', assets: [] }));
            let chain: ExplorerItem[];

            connector.ancestors(SCOPE, 'releases/189234011/').subscribe(c => chain = c);

            expect(chain.map(c => c.name)).toEqual(['octo/site', 'releases', 'v1.2.3']);
            expect(chain[chain.length - 1].id).toBe('releases/189234011/');
        });

        // Losing the folder because its label could not be read would be worse than
        // showing the number the id already carries.
        it('falls back to the number when the label cannot be read', () => {
            releases.release.mockReturnValue(throwError(() => new Error('rate limited')));
            let chain: ExplorerItem[];

            connector.ancestors(SCOPE, 'releases/189234011/').subscribe(c => chain = c);

            expect(chain.map(c => c.name)).toEqual(['octo/site', 'releases', '189234011']);
        });

        it('walks back to the repository without asking GitHub', () => {
            let chain: ExplorerItem[];
            connector.ancestors(SCOPE, 'code/feature%2Fx/src/util/').subscribe(c => chain = c);

            expect(chain.map(c => c.name)).toEqual(['octo/site', 'code', 'feature/x', 'src', 'util']);
            expect(chain[chain.length - 1].id).toBe('code/feature%2Fx/src/util/');
        });
    });

    describe('browsing releases and artifacts', () => {

        it('shows each release as a folder, marked when it is a draft', () => {
            releases.releases.mockReturnValue(of([
                { id: 2, tag: 'v2', label: 'v2 (draft)', publishedAt: 'T2', assets: [] },
                { id: 1, tag: 'v1', label: 'v1', publishedAt: 'T1', assets: [] },
            ]));
            let rows: ExplorerItem[];
            connector.listItems(SCOPE, 'releases/').subscribe(l => rows = l.rows);

            expect(rows.map(r => r.name)).toEqual(['v2 (draft)', 'v1']);
            expect(rows[0].lastModified).toBe('T2');
        });

        // GitHub answers newest first, and a tag sort puts v1.10.0 above v1.9.0 and the
        // newest release wherever the alphabet drops it.
        it('ranks releases in the order GitHub returned them', () => {
            releases.releases.mockReturnValue(of([
                { id: 2, tag: 'v1.9.0', label: 'v1.9.0', publishedAt: 'T2', assets: [] },
                { id: 1, tag: 'v1.10.0', label: 'v1.10.0', publishedAt: 'T1', assets: [] },
            ]));
            let rows: ExplorerItem[];
            connector.listItems(SCOPE, 'releases/').subscribe(l => rows = l.rows);

            // By name this would read v1.10.0 first, which is the bug.
            expect([...rows].sort(defaultOrder).map(r => r.name)).toEqual(['v1.9.0', 'v1.10.0']);
        });

        it('ranks runs in the order GitHub returned them', () => {
            artifacts.runs.mockReturnValue(of([
                { id: 812, label: 'CI #812', createdAt: 'T2', artifacts: [] },
                { id: 811, label: 'CI #811', createdAt: 'T1', artifacts: [] },
            ]));
            let rows: ExplorerItem[];
            connector.listItems(SCOPE, 'artifacts/').subscribe(l => rows = l.rows);

            expect([...rows].sort(defaultOrder).map(r => r.name)).toEqual(['CI #812', 'CI #811']);
        });

        // Keyed by id, not by tag: a draft can have a blank tag and two drafts can share
        // one, and either would make a folder that opens onto the wrong place.
        it('names a release folder by its id', () => {
            releases.releases.mockReturnValue(of([
                { id: 77, tag: '', label: 'Untitled draft (draft)', assets: [] },
            ]));
            let rows: ExplorerItem[];
            connector.listItems(SCOPE, 'releases/').subscribe(l => rows = l.rows);

            expect(rows[0].id).toBe('releases/77/');
        });

        // Reading the whole release list again to open one folder would cost every page
        // of it on a repository with hundreds.
        it("reads one release for its downloads", () => {
            releases.release.mockReturnValue(of({ id: 1, tag: 'v1', label: 'v1', assets: [{ id: 707, name: 'app.exe', size: 90, updatedAt: 'T' }] }));
            let rows: ExplorerItem[];
            connector.listItems(SCOPE, 'releases/1/').subscribe(l => rows = l.rows);

            expect(releases.release).toHaveBeenCalledWith('c1', 'octo/site', 1);
            expect(releases.releases).not.toHaveBeenCalled();
            expect(rows[0].id).toBe('releases/1/app.exe');
            expect(rows[0].size).toBe(90);
        });

        it('shows each run that left something behind', () => {
            artifacts.runs.mockReturnValue(of([
                { id: 812, label: 'CI #812', createdAt: 'T', artifacts: [] },
            ]));
            let rows: ExplorerItem[];
            connector.listItems(SCOPE, 'artifacts/').subscribe(l => rows = l.rows);

            expect(rows.map(r => r.name)).toEqual(['CI #812']);
            expect(rows[0].id).toBe('artifacts/812/');
            expect(rows[0].lastModified).toBe('T');
        });

        // The note says an artifact has gone; it must not reach the type column, which
        // reads the extension off the end of whatever it is given.
        it('says so on an artifact that has expired, without spoiling its type', () => {
            artifacts.artifactsOf.mockReturnValue(of([
                { id: 708, name: 'dist.zip', size: 4, createdAt: 'T', expired: true },
            ]));
            let rows: ExplorerItem[];
            connector.listItems(SCOPE, 'artifacts/812/').subscribe(l => rows = l.rows);

            expect(artifacts.artifactsOf).toHaveBeenCalledWith('c1', 'octo/site', 812);
            expect(rows[0].name).toBe('dist.zip (expired)');
            expect(rows[0].id).toBe('artifacts/812/dist.zip');
            expect(rows[0].extension).toBe('zip');
        });

        // There is no run to ask about, so these come back out of the listing that
        // gathered them rather than from the per-run endpoint.
        it('opens the folder holding artifacts with no run', () => {
            artifacts.runs.mockReturnValue(of([
                { id: 0, label: 'Run not recorded', artifacts: [
                        { id: 710, name: 'orphan.zip', size: 1, createdAt: 'T', expired: false }
                    ] },
            ]));
            let rows: ExplorerItem[];
            connector.listItems(SCOPE, 'artifacts/0/').subscribe(l => rows = l.rows);

            expect(artifacts.artifactsOf).not.toHaveBeenCalled();
            expect(rows.map(r => r.name)).toEqual(['orphan.zip']);
        });

        // The id addresses the run; the trail has to read as the row the user clicked did.
        it('reads a breadcrumb back out of an artifact id', () => {
            artifacts.runs.mockReturnValue(of([{ id: 812, label: 'CI #41', createdAt: 'T', artifacts: [] }]));
            let chain: ExplorerItem[];

            connector.ancestors(SCOPE, 'artifacts/812/').subscribe(c => chain = c);

            expect(chain.map(c => c.name)).toEqual(['octo/site', 'artifacts', 'CI #41']);
            expect(chain[2].displayPath).toBe('artifacts/CI #41');
            expect(chain[2].id).toBe('artifacts/812/');
        });
    });

    describe('opening a file and describing one', () => {

        it('reads the text of a file under a branch', () => {
            code.text.mockReturnValue(of('hello'));
            let text: string;
            connector.readFile(SCOPE, 'code/feature%2Fx/src/a.ts').subscribe(f => text = new TextDecoder().decode(f.bytes));

            expect(code.text).toHaveBeenCalledWith('c1', 'octo/site', 'feature/x', 'src/a.ts');
            expect(text).toBe('hello');
        });

        // Every caller reads .presignedLink off this, so a bare string renders nothing at
        // all and the viewer never learns there is a blob URL to give back.
        it('answers in the shape the viewer reads', () => {
            vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:one');
            code.bytes.mockReturnValue(of(new Blob(['x'])));
            let answer: {
                presignedLink: string;
            };
            connector.mediaUrl(SCOPE, 'code/main/a.png').subscribe(a => answer = a);

            expect(answer.presignedLink).toBe('blob:one');
        });

        // The viewer revokes each URL when its own dialog closes. Revoking here as well
        // would take one away from a second viewer still showing it.
        it('revokes nothing itself', () => {
            vi.spyOn(URL, 'createObjectURL').mockReturnValueOnce('blob:one').mockReturnValueOnce('blob:two');
            const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
            code.bytes.mockReturnValue(of(new Blob(['x'])));

            connector.mediaUrl(SCOPE, 'code/main/a.png').subscribe();
            connector.mediaUrl(SCOPE, 'code/main/b.png').subscribe();
            connector.releaseAll();

            expect(revoke).not.toHaveBeenCalled();
        });

        it('refuses to open what it cannot fetch', () => {
            const failures: Error[] = [];
            connector.readFile(SCOPE, 'releases/1/app.exe').subscribe({ error: e => failures.push(e) });
            connector.mediaUrl(SCOPE, 'artifacts/812/d.zip').subscribe({ error: e => failures.push(e) });

            expect(failures.length).toBe(2);
            expect(failures.every(f => f instanceof UnsupportedByConnector)).toBe(true);
        });

        it('streams the bytes of a file under a branch', async () => {
            code.bytes.mockReturnValue(of(new Blob(['hello'])));

            const stream = await firstValueFrom(connector.downloadStream(SCOPE, 'code/main/a.ts'));

            expect(code.bytes).toHaveBeenCalledWith('c1', 'octo/site', 'main', 'a.ts');
            expect(await new Response(stream).text()).toBe('hello');
            expect(lfs.downloadHref).not.toHaveBeenCalled();
        });

        describe('a file stored in Git LFS', () => {

            const HREF = 'https://github-cloud.githubusercontent.com/storage/k/1?sig=abc';

            function pointerInstead(): void {
                code.bytes.mockReturnValue(throwError(() => new LfsPointerFile('sha256:ab12', 13212672)));
            }

            it('fetches the content the pointer names', async () => {
                pointerInstead();
                lfs.downloadHref.mockReturnValue(of(HREF));
                const signed = vi.spyOn(TestBed.inject(GitHubApiService), 'signedStream').mockReturnValue(of(new Blob(['real bytes']).stream()));

                const stream = await firstValueFrom(connector.downloadStream(SCOPE, 'code/main/big.bin'));

                expect(lfs.downloadHref).toHaveBeenCalledWith('c1', 'octo/site', expect.objectContaining({ oid: 'sha256:ab12', size: 13212672 }), 'big.bin');
                expect(signed).toHaveBeenCalledWith(HREF);
                expect(await new Response(stream).text()).toBe('real bytes');
            });

            // GitHub answers the batch call per object, so a missing object is the LFS service's
            // error, and the copy that asked must fail with it rather than write the pointer.
            it('fails with the reason when GitHub does not hold the object', async () => {
                pointerInstead();
                lfs.downloadHref.mockReturnValue(throwError(() => new Error("GitHub does not have the contents of 'big.bin'.")));
                const signed = vi.spyOn(TestBed.inject(GitHubApiService), 'signedStream');
                let failure: Error;

                connector.downloadStream(SCOPE, 'code/main/big.bin').subscribe({ error: e => failure = e });
                await Promise.resolve();
                await Promise.resolve();

                expect(failure?.message).toContain('does not have the contents');
                expect(signed).not.toHaveBeenCalled();
            });

            // Asked before the batch call, so a refusal costs no request.
            it('refuses when the content host grant is declined', async () => {
                granted = false;
                pointerInstead();
                let failure: Error;

                connector.downloadStream(SCOPE, 'code/main/big.bin')
                    .subscribe({ error: e => failure = e });
                await Promise.resolve();
                await Promise.resolve();

                expect(failure).toBeInstanceOf(HostGrantDeniedError);
                expect(lfs.downloadHref).not.toHaveBeenCalled();
            });

            // Concurrent transfers de-duplicate onto one dialog by the origin list, so a
            // list of its own here would ask the user twice for the same host.
            it('asks for the same origins a release asset does', async () => {
                pointerInstead();
                lfs.downloadHref.mockReturnValue(of(HREF));
                vi.spyOn(TestBed.inject(GitHubApiService), 'signedStream').mockReturnValue(of(new Blob([]).stream()));
                vi.spyOn(TestBed.inject(GitHubApiService), 'redirected').mockReturnValue(of(null as unknown as ReadableStream));
                releases.release.mockReturnValue(of({ id: 1, tag: 'v1', label: 'v1',
                    assets: [{ id: 9001, name: 'app.exe', size: 90, updatedAt: 'T' }] }));

                await firstValueFrom(connector.downloadStream(SCOPE, 'code/main/big.bin'));
                await firstValueFrom(connector.downloadStream(SCOPE, 'releases/1/app.exe'));

                expect(vi.mocked(ensureOrigins).mock.calls.length).toBe(2);
                expect(vi.mocked(ensureOrigins).mock.calls[0]).toEqual(vi.mocked(ensureOrigins).mock.calls[1]);
            });

            // Preview reads the whole file into memory, which is exactly what an LFS file
            // must not do. The catch belongs to the download path alone.
            it('is still refused by the preview', async () => {
                pointerInstead();
                let failure: Error;

                connector.mediaUrl(SCOPE, 'code/main/big.bin').subscribe({ error: e => failure = e });
                await Promise.resolve();

                expect(failure.message).toContain('Git LFS');
                expect(lfs.downloadHref).not.toHaveBeenCalled();
            });
        });

        // A release asset, an artifact and a bare surface folder are all refused by
        // name, the same as readFile and mediaUrl.
        it('addresses a release asset by its own id, not its name', async () => {
            const redirected = vi.spyOn(TestBed.inject(GitHubApiService), 'redirected').mockReturnValue(of(null as unknown as ReadableStream));
            releases.release.mockReturnValue(of({ id: 1, tag: 'v1', label: 'v1',
                assets: [{ id: 9001, name: 'app.exe', size: 90, updatedAt: 'T' }] }));

            connector.downloadStream(SCOPE, 'releases/1/app.exe').subscribe();
            await Promise.resolve();

            expect(redirected).toHaveBeenCalledWith('c1', '/repos/octo/site/releases/assets/9001', 'application/octet-stream');
        });

        it('addresses an artifact by its own id', async () => {
            const redirected = vi.spyOn(TestBed.inject(GitHubApiService), 'redirected').mockReturnValue(of(null as unknown as ReadableStream));
            artifacts.artifactsOf.mockReturnValue(of([{ id: 55, name: 'd.zip', size: 4, createdAt: 'T', expired: false }]));

            connector.downloadStream(SCOPE, 'artifacts/812/d.zip').subscribe();
            await Promise.resolve();

            // Not octet-stream: that endpoint answers 415 to it rather than redirecting.
            expect(redirected).toHaveBeenCalledWith('c1', '/repos/octo/site/actions/artifacts/55/zip', 'application/vnd.github+json');
        });

        // GitHub deletes an artifact's contents when it expires, so there is nothing left
        // to ask for — and asking would spend a request to be told so.
        it('refuses an expired artifact without fetching it', () => {
            const redirected = vi.spyOn(TestBed.inject(GitHubApiService), 'redirected').mockImplementation(() => undefined);
            artifacts.artifactsOf.mockReturnValue(of([{ id: 55, name: 'd.zip', size: 4, createdAt: 'T', expired: true }]));
            let failure: Error;

            connector.downloadStream(SCOPE, 'artifacts/812/d.zip').subscribe({ error: e => failure = e });

            expect(failure.message).toContain('expired');
            expect(redirected).not.toHaveBeenCalled();
        });

        // The asset host is a separate origin the sign-in grant does not cover, so a
        // packaged build cannot read one until the user allows it.
        it('refuses an asset when the host grant is declined', async () => {
            granted = false;
            const redirected = vi.spyOn(TestBed.inject(GitHubApiService), 'redirected').mockImplementation(() => undefined);
            releases.release.mockReturnValue(of({ id: 1, tag: 'v1', label: 'v1',
                assets: [{ id: 9001, name: 'app.exe', size: 90, updatedAt: 'T' }] }));
            let failure: Error;

            connector.downloadStream(SCOPE, 'releases/1/app.exe')
                .subscribe({ error: e => failure = e });
            await Promise.resolve();
            await Promise.resolve();

            expect(failure).toBeInstanceOf(HostGrantDeniedError);
            expect(redirected).not.toHaveBeenCalled();
        });

        // Its redirect lands on Azure blob storage, which answers a cross-origin read, so
        // asking for the GitHub host would be a permission the download never uses.
        it('downloads an artifact without asking for a host grant', async () => {
            granted = false;
            const redirected = vi.spyOn(TestBed.inject(GitHubApiService), 'redirected').mockReturnValue(of(null as unknown as ReadableStream));
            artifacts.artifactsOf.mockReturnValue(of([{ id: 55, name: 'd.zip', size: 4, createdAt: 'T', expired: false }]));

            connector.downloadStream(SCOPE, 'artifacts/812/d.zip').subscribe();
            await Promise.resolve();

            expect(redirected).toHaveBeenCalled();
        });

        it('says a file is gone when the listing no longer has it', () => {
            releases.release.mockReturnValue(of({ id: 1, tag: 'v1', label: 'v1', assets: [] }));
            let failure: Error;

            connector.downloadStream(SCOPE, 'releases/1/app.exe').subscribe({ error: e => failure = e });

            expect(failure.message).toContain('no longer in the repository');
        });

        it('refuses a folder rather than a file', () => {
            let failure: Error;

            connector.downloadStream(SCOPE, 'code/').subscribe({ error: e => failure = e });

            expect(failure.message).toContain('folder');
        });

        function effective(item: Partial<ExplorerItem>) {
            return effectiveCapabilities(connector.capabilities(), connector.itemCapabilities(item as ExplorerItem));
        }

        // A release asset and an artifact are both fetched through a redirect to a host
        // the extension has not been granted, so the viewer must not offer them.
        it('offers view, copy and download on a file under code', () => {
            const caps = effective({ id: 'code/main/a.ts', isFolder: false });
            expect(caps.view).toBe(true);
            expect(caps.copy).toBe(true);
            expect(caps.download).toBe(true);
        });

        // GitHub has no endpoint for a folder's bytes, only for one file at a time.
        it('lets a folder inside a branch be copied', () => {
            const caps = effective({ id: 'code/main/src/', isFolder: true });
            expect(caps.copy).toBe(true);
            expect(caps.download).toBe(true);
        });

        // Every branch at once, which is not what anyone means by dragging a folder.
        it('withdraws copy from a whole surface', () => {
            const caps = effective({ id: 'code/', isFolder: true });
            expect(caps.copy).toBe(false);
            expect(caps.download).toBe(false);
        });

        // A release asset and an artifact arrive as a stream from a redirect, which the
        // viewer cannot show — but they copy and download like anything else.
        it('withdraws only view outside code', () => {
            const caps = effective({ id: 'releases/1/a.exe', isFolder: false });
            expect(caps.view).toBe(false);
            expect(caps.copy).toBe(true);
            expect(caps.download).toBe(true);
        });

        it('describes a file by what the branch listing knows', () => {
            code.entry.mockReturnValue(of({ name: 'a.ts', path: 'src/a.ts', isFolder: false, size: 12, sha: 'b1' }));
            let props: ObjectMetadata;
            connector.getProperties(SCOPE, 'code/main/src/a.ts').subscribe(p => props = p);

            expect(props.metadata).toEqual([
                { key: 'Path', value: 'src/a.ts' },
                { key: 'Branch', value: 'main' },
                { key: 'Size', value: 12 },
                { key: 'Blob', value: 'b1' },
            ]);
            expect(props.userMetadata).toEqual([]);
        });

        // The repository holds a 130-byte pointer, so the listing's size is the pointer's.
        it('reports the size the pointer names for a file stored in Git LFS', () => {
            code.entry.mockReturnValue(of({ name: 'clip.mp4', path: 'clip.mp4', isFolder: false, size: 130, sha: 'b1' }));
            pointerAt.mockReturnValue(of({ oid: 'sha256:abc', size: 12_000_000 }));
            let props: ObjectMetadata;
            connector.getProperties(SCOPE, 'code/main/clip.mp4').subscribe(p => props = p);

            expect(props.metadata).toEqual([
                { key: 'Path', value: 'clip.mp4' },
                { key: 'Branch', value: 'main' },
                { key: 'Size', value: 12_000_000 },
                { key: 'Stored in', value: 'Git LFS' },
                { key: 'Blob', value: 'b1' },
            ]);
        });

        // Opening properties must not download the file it is describing.
        it('reads nothing for a file too large to be a pointer', () => {
            code.entry.mockReturnValue(of({ name: 'big.bin', path: 'big.bin', isFolder: false, size: 5000, sha: 'b1' }));
            let props: ObjectMetadata;
            connector.getProperties(SCOPE, 'code/main/big.bin').subscribe(p => props = p);

            expect(pointerAt).not.toHaveBeenCalled();
            expect(props.metadata.map(m => m.key)).toEqual(['Path', 'Branch', 'Size', 'Blob']);
        });

        it('reads nothing when the listing reports no size at all', () => {
            code.entry.mockReturnValue(of({ name: 'a.ts', path: 'a.ts', isFolder: false, sha: 'b1' }));
            connector.getProperties(SCOPE, 'code/main/a.ts').subscribe();

            expect(pointerAt).not.toHaveBeenCalled();
        });

        it('says nothing about LFS for an ordinary small file', () => {
            code.entry.mockReturnValue(of({ name: 'a.ts', path: 'a.ts', isFolder: false, size: 12, sha: 'b1' }));
            let props: ObjectMetadata;
            connector.getProperties(SCOPE, 'code/main/a.ts').subscribe(p => props = p);

            // Read by the blob's own sha: nothing resolves a branch, so nothing can move.
            expect(pointerAt).toHaveBeenCalledWith('c1', 'octo/site', 'b1');
            expect(props.metadata.map(m => m.key)).toEqual(['Path', 'Branch', 'Size', 'Blob']);
            expect(props.metadata[2].value).toBe(12);
        });

        it('still describes the file when the extra read fails', () => {
            code.entry.mockReturnValue(of({ name: 'a.ts', path: 'a.ts', isFolder: false, size: 12, sha: 'b1' }));
            pointerAt.mockReturnValue(throwError(() => new Error('offline')));
            let props: ObjectMetadata;
            connector.getProperties(SCOPE, 'code/main/a.ts').subscribe(p => props = p);

            expect(props.metadata.map(m => m.key)).toEqual(['Path', 'Branch', 'Size', 'Blob']);
        });

        // Without one there is no blob to ask for, and the request would name 'undefined'.
        it('reads nothing when the listing carries no blob hash', () => {
            code.entry.mockReturnValue(of({ name: 'a.ts', path: 'a.ts', isFolder: false, size: 12 }));
            connector.getProperties(SCOPE, 'code/main/a.ts').subscribe();

            expect(pointerAt).not.toHaveBeenCalled();
        });

        it('reads a file exactly at the threshold', () => {
            code.entry.mockReturnValue(of({ name: 'a.ts', path: 'a.ts', isFolder: false, size: 1024, sha: 'b1' }));
            connector.getProperties(SCOPE, 'code/main/a.ts').subscribe();

            expect(pointerAt).toHaveBeenCalled();
        });

        // The extra read can be the call that finds the token gone.
        it('does not hide a refused sign-in behind the dialog', () => {
            code.entry.mockReturnValue(of({ name: 'a.ts', path: 'a.ts', isFolder: false, size: 12, sha: 'b1' }));
            pointerAt.mockReturnValue(throwError(() => new GitHubNotSignedIn()));
            let failure: Error;
            connector.getProperties(SCOPE, 'code/main/a.ts').subscribe({ error: e => failure = e });

            expect(failure instanceof GitHubNotSignedIn).toBe(true);
        });


        it('reports an empty LFS file as empty, not as its pointer', () => {
            code.entry.mockReturnValue(of({ name: 'a.ts', path: 'a.ts', isFolder: false, size: 130, sha: 'b1' }));
            pointerAt.mockReturnValue(of({ oid: 'sha256:abc', size: 0 }));
            let props: ObjectMetadata;
            connector.getProperties(SCOPE, 'code/main/a.ts').subscribe(p => props = p);

            // An LFS-tracked file that really is empty. 130 is the pointer, never the file.
            expect(props.metadata[2]).toEqual({ key: 'Size', value: 0 });
        });

        it('describes a release download', () => {
            releases.release.mockReturnValue(of({ id: 1, tag: 'v1', label: 'v1', assets: [
                    { id: 707, name: 'app.exe', size: 90, updatedAt: 'T', contentType: 'application/octet-stream', downloadCount: 7 },
                ] }));
            let props: ObjectMetadata;
            connector.getProperties(SCOPE, 'releases/1/app.exe').subscribe(p => props = p);

            expect(props.metadata.map(m => m.key)).toEqual(['Size', 'Content type', 'Downloads', 'Updated']);
            expect(props.metadata[2].value).toBe(7);
        });

        it('describes an artifact and says whether it is still there', () => {
            artifacts.artifactsOf.mockReturnValue(of([
                { id: 705, name: 'd.zip', size: 4, createdAt: 'C', expired: true, expiresAt: 'E' },
            ]));
            let props: ObjectMetadata;
            connector.getProperties(SCOPE, 'artifacts/812/d.zip').subscribe(p => props = p);

            expect(props.metadata).toEqual([
                { key: 'Size', value: 4 },
                { key: 'Created', value: 'C' },
                { key: 'Expired', value: 'E' },
                { key: 'Still available', value: 'No' },
            ]);
        });

        it('refuses to describe something the listing no longer has', () => {
            releases.release.mockReturnValue(of({ id: 1, tag: 'v1', label: 'v1', assets: [] }));
            let failure: Error;
            connector.getProperties(SCOPE, 'releases/1/gone.exe').subscribe({ error: e => failure = e });

            expect(failure instanceof UnsupportedByConnector).toBe(true);
        });
    });

    describe('unfinished uploads', () => {
        it('refuses all three: there is no multipart here', () => {
            const errors: Error[] = [];
            connector.listUnfinishedUploads(SCOPE).subscribe({ error: e => errors.push(e) });
            connector.measureUnfinishedUpload(SCOPE, 'k', 'u').subscribe({ error: e => errors.push(e) });
            connector.abortMultipartUpload(SCOPE, 'k', 'u').subscribe({ error: e => errors.push(e) });

            expect(errors.length).toBe(3);
            errors.forEach(e => expect(e).toBeInstanceOf(UnsupportedByConnector));
        });
    });

    it('refuses checkExposure: there is no bucket to probe here', () => {
        let failure: Error;
        connector.checkExposure(SCOPE).subscribe({ error: e => failure = e });

        expect(failure instanceof UnsupportedByConnector).toBe(true);
    });

    // A link in a viewed file names a path under a branch; only that is looked up on its own.
    describe('item', () => {
        it('answers a file under code/ with the row its folder lists', async () => {
            code.item.mockReturnValue(of({ name: 'a.md', path: 'docs/a.md', isFolder: false, size: 12 }));
            code.entries.mockReturnValue(of([{ name: 'a.md', path: 'docs/a.md', isFolder: false, size: 12 }]));

            const item = await firstValueFrom(connector.item(SCOPE, 'code/main/docs/a.md'));

            expect(code.item).toHaveBeenCalledWith(SCOPE.connectionId, SCOPE.rootId, 'main', 'docs/a.md');
            expect(item).toEqual((await firstValueFrom(connector.listItems(SCOPE, 'code/main/docs/'))).rows[0]);
            expect(item.permission).toBe('READ');
        });

        it('answers a folder named without its slash as a folder, and nothing for a missing path', async () => {
            code.item.mockReturnValue(of({ name: 'guide', path: 'docs/guide', isFolder: true }));
            const folder = await firstValueFrom(connector.item(SCOPE, 'code/main/docs/guide'));
            expect([folder.id, folder.isFolder]).toEqual(['code/main/docs/guide/', true]);

            code.item.mockReturnValue(of(undefined));
            expect(await firstValueFrom(connector.item(SCOPE, 'code/main/docs/missing.md'))).toBeUndefined();
        });

        it('answers a slashed path with a folder only, never a file of that name', async () => {
            code.item.mockReturnValue(of({ name: 'guide', path: 'docs/guide', isFolder: true }));
            expect((await firstValueFrom(connector.item(SCOPE, 'code/main/docs/guide/'))).isFolder).toBe(true);

            code.item.mockReturnValue(of({ name: 'a.md', path: 'docs/a.md', isFolder: false, size: 12 }));
            expect(await firstValueFrom(connector.item(SCOPE, 'code/main/docs/a.md/'))).toBeUndefined();
        });

        it('refuses ids it cannot describe on their own, so the caller pages instead', async () => {
            for (const id of ['code/main', 'releases/1/app.exe', 'artifacts/812/d.zip', 'code/']) {
                await expect(firstValueFrom(connector.item(SCOPE, id)), id).rejects.toBeInstanceOf(UnsupportedByConnector);
            }
            expect(code.item).not.toHaveBeenCalled();
        });

        it('refuses a path the contents API will not describe, so the caller pages the tree', async () => {
            for (const status of [403, 406, 415]) {
                code.item.mockReturnValue(throwError(() => new HttpErrorResponse({ status, statusText: 'Refused' })));
                await expect(firstValueFrom(connector.item(SCOPE, 'code/main/docs/big.pdf')), String(status)).rejects.toBeInstanceOf(UnsupportedByConnector);
            }
        });

        it('keeps a rate limit and a sign-in errors, which paging would only meet again', async () => {
            const rateLimit = new HttpErrorResponse({ status: 403, statusText: 'Forbidden',
                headers: new HttpHeaders({ 'x-ratelimit-remaining': '0' }) });
            for (const error of [rateLimit, new GitHubNotSignedIn()]) {
                code.item.mockReturnValue(throwError(() => error));
                await expect(firstValueFrom(connector.item(SCOPE, 'code/main/docs/a.md'))).rejects.toEqual(error);
            }
        });
    });
});
