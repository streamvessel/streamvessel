import { fakeAsync, flushMicrotasks, TestBed } from '@angular/core/testing';
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { GitHubRelease, GitHubReleasesService } from './github-releases.service';
import { GitHubTokenStore } from './github-token.store';
import { KeyValueStorage } from '../../../../service/runtime/key-value-storage';
import { fakeKeyValueStorage } from '../testing/fake-key-value-storage';

const API = 'https://api.github.com';
const REPO = 'octo/site';
const RELEASES = `${API}/repos/${REPO}/releases?per_page=100&page=1`;

function release(tag: string, extra: Record<string, unknown> = {}) {
    return { id: 1, tag_name: tag, draft: false, prerelease: false, assets: [], ...extra };
}

function asset(name: string, size: number, updatedAt: string, id = 0) {
    return { id, name, size, updated_at: updatedAt };
}

describe('GitHubReleasesService', () => {

    let releases: GitHubReleasesService;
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
        releases = TestBed.inject(GitHubReleasesService);
        http = TestBed.inject(HttpTestingController);
    });

    afterEach(() => http.verify());

    function read(body: unknown): GitHubRelease[] {
        let held: GitHubRelease[];
        releases.releases('c1', REPO).subscribe(r => held = r);
        flushMicrotasks();
        http.expectOne(RELEASES).flush(body);
        flushMicrotasks();
        return held;
    }

    // GitHub answers newest first, and that is the order a user expects to browse.
    it('keeps the order GitHub returned', fakeAsync(() => {
        const list = read([release('v3.0.0'), release('v1.9.0'), release('v2.0.0')]);

        expect(list.map(r => r.tag)).toEqual(['v3.0.0', 'v1.9.0', 'v2.0.0']);
    }));

    it('takes the tag verbatim, slashes and all', fakeAsync(() => {
        const list = read([release('release/2026-09-01')]);

        expect(list[0].tag).toBe('release/2026-09-01');
        expect(list[0].label).toBe('release/2026-09-01');
    }));

    it('marks a draft', fakeAsync(() => {
        const list = read([release('v4.0.0', { draft: true })]);

        expect(list[0].label).toBe('v4.0.0 (draft)');
    }));

    it('marks a pre-release', fakeAsync(() => {
        const list = read([release('v4.0.0-rc1', { prerelease: true })]);

        expect(list[0].label).toBe('v4.0.0-rc1 (pre-release)');
    }));

    it('calls a draft a draft when it is also a pre-release', fakeAsync(() => {
        const list = read([release('v4.0.0-rc2', { draft: true, prerelease: true })]);

        expect(list[0].label).toBe('v4.0.0-rc2 (draft)');
    }));

    // The assets are already in the release record; asking again per release would be a
    // request per folder. http.verify() in afterEach is what proves none was sent.
    it('reads the assets out of the release record', fakeAsync(() => {
        const list = read([release('v1.0.0', {
                assets: [asset('app.zip', 1024, '2026-09-01T10:00:00Z', 9001),
                    asset('notes.txt', 12, '2026-09-02T11:00:00Z', 9002)],
            })]);

        expect(list[0].assets).toEqual([
            // The id, not the name, is what the download endpoint is addressed by.
            expect.objectContaining({ id: 9001, name: 'app.zip', size: 1024, updatedAt: '2026-09-01T10:00:00Z' }),
            expect.objectContaining({ id: 9002, name: 'notes.txt', size: 12, updatedAt: '2026-09-02T11:00:00Z' }),
        ]);
    }));

    // Shown in properties, so a caller can tell what a download is and how often it has
    // been taken without asking GitHub a second time.
    it('reads the content type and download count too', fakeAsync(() => {
        const list = read([release('v1.0.0', {
                assets: [{ name: 'app.zip', size: 1, updated_at: 'T', content_type: 'application/zip', download_count: 42 }],
            })]);

        expect(list[0].assets[0].contentType).toBe('application/zip');
        expect(list[0].assets[0].downloadCount).toBe(42);
    }));

    it('keeps a release that has no assets', fakeAsync(() => {
        const list = read([release('v0.1.0'), { id: 2, tag_name: 'v0.2.0', draft: false, prerelease: false }]);

        expect(list.map(r => r.tag)).toEqual(['v0.1.0', 'v0.2.0']);
        expect(list.map(r => r.assets)).toEqual([[], []]);
    }));

    it('reads an empty body as no releases', fakeAsync(() => {
        expect(read(null)).toEqual([]);
    }));
});
