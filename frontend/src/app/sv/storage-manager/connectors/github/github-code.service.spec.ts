import { fakeAsync, flushMicrotasks, TestBed } from '@angular/core/testing';
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { GitHubBranch, GitHubCodeService, GitHubEntry } from './github-code.service';
import { GitHubTokenStore } from './github-token.store';
import { KeyValueStorage } from '../../../../service/runtime/key-value-storage';
import { fakeKeyValueStorage } from '../testing/fake-key-value-storage';
import { firstValueFrom } from 'rxjs';
import { UnsupportedByConnector } from '../../service/dto/unsupported-by-connector';

const API = 'https://api.github.com';
const REPO = 'octo/site';
const REPO_URL = `${API}/repos/${REPO}`;
const BRANCHES = `${REPO_URL}/branches?per_page=100&page=1`;
const WHOLE = (sha: string) => `${REPO_URL}/git/trees/${sha}?recursive=1`;
const LEVEL = (sha: string) => `${REPO_URL}/git/trees/${sha}`;
const CONTENTS = (path: string, sha: string) => `${REPO_URL}/contents/${path}?ref=${sha}`;

function branch(name: string, sha: string) {
    return { name, commit: { sha } };
}

function blob(path: string, size: number, sha = 'b') {
    return { path, type: 'blob', size, sha };
}

function folder(path: string, sha = 't') {
    return { path, type: 'tree', sha };
}

// The byte read asks for an arraybuffer, so the test harness will not take a blob.
/** A prefix read is a native promise, so a byte test settles by awaiting, not by flushing. */
function settle(): Promise<void> {
    return new Promise(resolve => setTimeout(resolve));
}

describe('GitHubCodeService', () => {

    let code: GitHubCodeService;
    let http: HttpTestingController;

    beforeEach(() => {
        const store: Record<string, unknown> = { 'GHT_c1': { accessToken: 'gho_1' } };
        TestBed.configureTestingModule({
            imports: [HttpClientTestingModule],
            providers: [
                GitHubTokenStore,
                { provide: KeyValueStorage, useValue: fakeKeyValueStorage(store) },
            ],
        });
        code = TestBed.inject(GitHubCodeService);
        http = TestBed.inject(HttpTestingController);
    });

    afterEach(() => http.verify());

    function answerBranchList(list = [branch('main', 's1'), branch('dev', 's2')]): void {
        http.expectOne(BRANCHES).flush(list);
        flushMicrotasks();
    }

    /** The byte tests run outside the fake clock, so they settle rather than flush. */
    async function answerBranchListAsync(): Promise<void> {
        http.expectOne(BRANCHES).flush([branch('main', 's1'), branch('dev', 's2')]);
        await settle();
    }

    describe('branches', () => {

        it('puts the default branch first and sorts the rest', fakeAsync(() => {
            let branches: GitHubBranch[];
            code.branches('c1', REPO).subscribe(b => branches = b);
            flushMicrotasks();

            http.expectOne(REPO_URL).flush({ default_branch: 'main' });
            flushMicrotasks();
            answerBranchList([branch('zeta', 's3'), branch('dev', 's2'), branch('main', 's1')]);

            expect(branches.map(b => b.name)).toEqual(['main', 'dev', 'zeta']);
            expect(branches[0].isDefault).toBe(true);
        }));
    });

    describe('entries', () => {

        it('lists one folder out of the whole-branch listing', fakeAsync(() => {
            let entries: GitHubEntry[];
            code.entries('c1', REPO, 'main', '').subscribe(e => entries = e);
            flushMicrotasks();
            answerBranchList();

            http.expectOne(WHOLE('s1')).flush({
                truncated: false,
                tree: [folder('src'), blob('README.md', 12), blob('src/app.ts', 40)],
            });

            expect(entries.map(e => e.name).sort()).toEqual(['README.md', 'src']);
            expect(entries.find(e => e.name === 'README.md').size).toBe(12);
            expect(entries.find(e => e.name === 'src').size).toBeUndefined();
        }));

        it('lists a folder below the root', fakeAsync(() => {
            let entries: GitHubEntry[];
            code.entries('c1', REPO, 'main', 'src/').subscribe(e => entries = e);
            flushMicrotasks();
            answerBranchList();

            http.expectOne(WHOLE('s1')).flush({
                truncated: false,
                tree: [folder('src'), blob('src/app.ts', 40), folder('src/util'), blob('src/util/x.ts', 3)],
            });

            expect(entries.map(e => e.path).sort()).toEqual(['src/app.ts', 'src/util']);
        }));

        // The point of reading a whole branch at once. Its commit names it, so a listing
        // already read can never be stale.
        it('reads a branch listing once however many folders are opened', fakeAsync(() => {
            code.entries('c1', REPO, 'main', '').subscribe();
            flushMicrotasks();
            answerBranchList();
            http.expectOne(WHOLE('s1')).flush({ truncated: false, tree: [folder('src')] });
            flushMicrotasks();

            code.entries('c1', REPO, 'main', 'src/').subscribe();
            flushMicrotasks();
            answerBranchList();

            http.expectNone(WHOLE('s1'));
        }));

        // Which commit a branch points at changes when someone pushes, so a cached answer
        // would hand back yesterday's files to anyone who refreshed.
        it('re-reads the branch when it has moved', fakeAsync(() => {
            code.entries('c1', REPO, 'main', '').subscribe();
            flushMicrotasks();
            answerBranchList();
            http.expectOne(WHOLE('s1')).flush({ truncated: false, tree: [] });
            flushMicrotasks();

            let entries: GitHubEntry[];
            code.entries('c1', REPO, 'main', '').subscribe(e => entries = e);
            flushMicrotasks();
            answerBranchList([branch('main', 's9')]);

            http.expectOne(WHOLE('s9')).flush({ truncated: false, tree: [blob('new.ts', 1)] });
            expect(entries.map(e => e.name)).toEqual(['new.ts']);
        }));

        // Two panes opening the same folder would otherwise both download a listing that
        // GitHub caps at seven megabytes.
        it('downloads a listing once when two callers ask together', fakeAsync(() => {
            code.entries('c1', REPO, 'main', '').subscribe();
            code.entries('c1', REPO, 'main', 'src/').subscribe();
            flushMicrotasks();
            http.match(BRANCHES).forEach(r => r.flush([branch('main', 's1')]));
            flushMicrotasks();

            http.expectOne(WHOLE('s1')).flush({ truncated: false, tree: [folder('src')] });
        }));

        describe('when the repository is too large to read whole', () => {

            it('walks it folder by folder instead', fakeAsync(() => {
                let entries: GitHubEntry[];
                code.entries('c1', REPO, 'main', 'src/').subscribe(e => entries = e);
                flushMicrotasks();
                answerBranchList();

                http.expectOne(WHOLE('s1')).flush({ truncated: true, tree: [] });
                flushMicrotasks();
                http.expectOne(LEVEL('s1')).flush({ tree: [folder('src', 'tsrc')] });
                flushMicrotasks();
                http.expectOne(LEVEL('tsrc')).flush({
                    tree: [blob('app.ts', 40, 'b1'), folder('util', 'tutil')],
                });

                expect(entries.map(e => e.path).sort()).toEqual(['src/app.ts', 'src/util']);
                expect(entries.find(e => e.name === 'app.ts').size).toBe(40);
            }));

            it('remembers rather than asking for the whole listing again', fakeAsync(() => {
                code.entries('c1', REPO, 'main', '').subscribe();
                flushMicrotasks();
                answerBranchList();
                http.expectOne(WHOLE('s1')).flush({ truncated: true, tree: [] });
                flushMicrotasks();
                http.expectOne(LEVEL('s1')).flush({ tree: [] });
                flushMicrotasks();

                code.entries('c1', REPO, 'main', '').subscribe();
                flushMicrotasks();
                answerBranchList();

                http.expectNone(WHOLE('s1'));
                http.expectNone(LEVEL('s1'));
            }));

            it('refuses a folder the branch does not have', fakeAsync(() => {
                let failure: Error;
                code.entries('c1', REPO, 'main', 'gone/').subscribe({ error: e => failure = e });
                flushMicrotasks();
                answerBranchList();

                http.expectOne(WHOLE('s1')).flush({ truncated: true, tree: [] });
                flushMicrotasks();
                http.expectOne(LEVEL('s1')).flush({ tree: [] });

                expect(failure.message).toContain('gone/');
            }));

            it('refuses a level that comes back truncated, naming it', fakeAsync(() => {
                let failure: Error;
                code.entries('c1', REPO, 'main', 'src/').subscribe({ error: e => failure = e });
                flushMicrotasks();
                answerBranchList();

                http.expectOne(WHOLE('s1')).flush({ truncated: true, tree: [] });
                flushMicrotasks();
                http.expectOne(LEVEL('s1')).flush({ truncated: false, tree: [folder('src', 'tsrc')] });
                flushMicrotasks();
                http.expectOne(LEVEL('tsrc')).flush({ truncated: true, tree: [blob('app.ts', 40)] });

                expect(failure.message).toContain("'src'");
            }));

            // A truncated tree cached is a short listing that outlives the request that
            // produced it: the second open would read it back with no error at all.
            it('does not remember a truncated level', fakeAsync(() => {
                let first: Error;
                code.entries('c1', REPO, 'main', 'src/').subscribe({ error: e => first = e });
                flushMicrotasks();
                answerBranchList();
                http.expectOne(WHOLE('s1')).flush({ truncated: true, tree: [] });
                flushMicrotasks();
                http.expectOne(LEVEL('s1')).flush({ truncated: false, tree: [folder('src', 'tsrc')] });
                flushMicrotasks();
                http.expectOne(LEVEL('tsrc')).flush({ truncated: true, tree: [blob('app.ts', 40)] });
                expect(first.message).toContain("'src'");

                // Everything that answered cleanly is remembered, so only the truncated
                // read is asked for again — and it must be asked for, not recalled.
                let second: Error;
                code.entries('c1', REPO, 'main', 'src/').subscribe({ error: e => second = e });
                flushMicrotasks();
                answerBranchList();
                http.expectOne(LEVEL('tsrc')).flush({ truncated: true, tree: [blob('app.ts', 40)] });

                expect(second.message).toContain("'src'");
            }));

            // Truncation cuts entries off a tree, so the child a descent is looking for can
            // vanish the same way a real absence would — the two must not read alike.
            it('blames the folder that overflowed, not the child it was looking for', fakeAsync(() => {
                let failure: Error;
                code.entries('c1', REPO, 'main', 'a/b/').subscribe({ error: e => failure = e });
                flushMicrotasks();
                answerBranchList();

                http.expectOne(WHOLE('s1')).flush({ truncated: true, tree: [] });
                flushMicrotasks();
                http.expectOne(LEVEL('s1')).flush({ truncated: false, tree: [folder('a', 'ta')] });
                flushMicrotasks();
                http.expectOne(LEVEL('ta')).flush({ truncated: true, tree: [] });

                expect(failure.message).toContain("'a'");
                expect(failure.message).not.toContain("'b'");
                expect(failure.message).not.toContain('has no folder');
            }));
        });

        it('refuses a branch the repository does not have', fakeAsync(() => {
            let failure: Error;
            code.entries('c1', REPO, 'gone', '').subscribe({ error: e => failure = e });
            flushMicrotasks();
            answerBranchList();

            expect(failure.message).toContain('gone');
        }));

        it('treats an empty body as an empty listing', fakeAsync(() => {
            let entries: GitHubEntry[];
            code.entries('c1', REPO, 'main', '').subscribe(e => entries = e);
            flushMicrotasks();
            answerBranchList();

            http.expectOne(WHOLE('s1')).flush(null);

            expect(entries).toEqual([]);
        }));
    });

    // One path from the contents API, for a link in a viewed file: no tree is read for it.
    describe('describing one path', () => {
        const ask = (path: string) => {
            let answer: GitHubEntry | undefined | 'pending' = 'pending';
            code.item('c1', REPO, 'main', path).subscribe(entry => answer = entry);
            flushMicrotasks();
            answerBranchList();
            return () => answer;
        };

        it('answers a file with its size and sha', fakeAsync(() => {
            const answer = ask('docs/a b.md');
            http.expectOne(CONTENTS('docs/a%20b.md', 's1'))
                .flush({ type: 'file', name: 'a b.md', path: 'docs/a b.md', size: 12, sha: 'x1' });
            expect(answer()).toEqual({ name: 'a b.md', path: 'docs/a b.md', isFolder: false, size: 12, sha: 'x1' });
        }));

        it('answers a folder, which the object media type answers as type dir', fakeAsync(() => {
            const answer = ask('docs/guide');
            http.expectOne(CONTENTS('docs/guide', 's1')).flush({ type: 'dir', name: 'guide', path: 'docs/guide', sha: 't1',
                entries: [{ type: 'file', name: 'x.md', path: 'docs/guide/x.md' }] });
            expect(answer()).toEqual({ name: 'guide', path: 'docs/guide', isFolder: true, sha: 't1' });
        }));

        it('answers undefined for a path the commit does not hold', fakeAsync(() => {
            const answer = ask('docs/missing.md');
            http.expectOne(CONTENTS('docs/missing.md', 's1')).flush({ message: 'Not Found' }, { status: 404, statusText: 'Not Found' });
            expect(answer()).toBeUndefined();
        }));

        it('fails where the repository has gone, rather than answering nothing there', fakeAsync(() => {
            let failure: unknown;
            let answered = false;
            code.item('c1', REPO, 'main', 'docs/a.md').subscribe({ next: () => answered = true, error: e => failure = e });
            flushMicrotasks();
            http.expectOne(BRANCHES).flush({ message: 'Not Found' }, { status: 404, statusText: 'Not Found' });
            flushMicrotasks();
            expect(answered).toBe(false);
            expect(failure).toEqual(expect.objectContaining({ status: 404 }));
        }));

        it('asks in the object media type, which describes a file over 1 MB', fakeAsync(() => {
            ask('docs/big.pdf');
            const req = http.expectOne(CONTENTS('docs/big.pdf', 's1'));
            expect(req.request.headers.get('Accept')).toBe('application/vnd.github.object');
            req.flush({ type: 'file', name: 'big.pdf', path: 'docs/big.pdf', size: 5_000_000, sha: 'x2' });
        }));

        // The API follows a symlink to its target's record, which is not the row the folder's
        // listing holds, so the caller pages for it instead.
        it('refuses a symlink, which the API answers with its target', fakeAsync(() => {
            let failure: unknown;
            code.item('c1', REPO, 'main', 'docs/latest.md').subscribe({ error: e => failure = e });
            flushMicrotasks();
            answerBranchList();
            http.expectOne(CONTENTS('docs/latest.md', 's1'))
                .flush({ type: 'file', name: 'v2.md', path: 'docs/v2.md', size: 9 });
            expect(failure).toEqual(expect.any(UnsupportedByConnector));
        }));
    });

    describe('reading a file', () => {

        it('reads its text off the commit, not the branch name', fakeAsync(() => {
            let text: string;
            code.text('c1', REPO, 'main', 'src/a.ts').subscribe(t => text = t);
            flushMicrotasks();
            answerBranchList();

            http.expectOne(CONTENTS('src/a.ts', 's1')).flush('hello');

            expect(text).toBe('hello');
        }));

        // '#' would otherwise cut the request short at the fragment, dropping the ref.
        it('encodes each segment of the path', fakeAsync(() => {
            code.text('c1', REPO, 'main', 'src/C#/a b.ts').subscribe();
            flushMicrotasks();
            answerBranchList();

            http.expectOne(CONTENTS('src/C%23/a%20b.ts', 's1')).flush('x');
        }));

        it('asks for the bytes when the viewer needs them', async () => {
            const bytes = firstValueFrom(code.bytes('c1', REPO, 'main', 'a.png'));
            await settle();
            await answerBranchListAsync();

            http.expectOne(CONTENTS('a.png', 's1')).flush(new Blob(['xy']));

            expect((await bytes).size).toBe(2);
        });

        // A player refuses a source typed with GitHub's own vendor type, so an untyped
        // blob the browser can work out is better than a wrongly typed one.
        it('drops the vendor type GitHub answers with', async () => {
            const bytes = firstValueFrom(code.bytes('c1', REPO, 'main', 'a.png'));
            await settle();
            await answerBranchListAsync();

            http.expectOne(CONTENTS('a.png', 's1')).flush(new Blob(['xy']), { headers: { 'content-type': 'application/vnd.github.raw' } });

            expect((await bytes).type).toBe('');
        });

        it('keeps a real media type when GitHub knows one', async () => {
            const bytes = firstValueFrom(code.bytes('c1', REPO, 'main', 'a.png'));
            await settle();
            await answerBranchListAsync();

            http.expectOne(CONTENTS('a.png', 's1')).flush(new Blob(['xy']), { headers: { 'content-type': 'image/png' } });

            expect((await bytes).type).toBe('image/png');
        });

        it('finds one row out of the folder it sits in', fakeAsync(() => {
            let entry: GitHubEntry;
            code.entry('c1', REPO, 'main', 'src/a.ts').subscribe(e => entry = e);
            flushMicrotasks();
            answerBranchList();

            http.expectOne(WHOLE('s1')).flush({
                truncated: false,
                tree: [folder('src'), blob('src/a.ts', 40, 'b9'), blob('src/b.ts', 1)],
            });

            expect(entry.sha).toBe('b9');
            expect(entry.size).toBe(40);
        }));
    });
});
