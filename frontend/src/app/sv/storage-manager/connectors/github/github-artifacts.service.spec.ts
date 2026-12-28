import { fakeAsync, flushMicrotasks, TestBed } from '@angular/core/testing';
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { GitHubArtifactsService, GitHubRun } from './github-artifacts.service';
import { GitHubTokenStore } from './github-token.store';
import { KeyValueStorage } from '../../../../service/runtime/key-value-storage';
import { fakeKeyValueStorage } from '../testing/fake-key-value-storage';

const API = 'https://api.github.com';
const REPO = 'octo/site';
const ARTIFACTS = `${API}/repos/${REPO}/actions/artifacts?per_page=100&page=1`;
const RUNS = (page: number) => `${API}/repos/${REPO}/actions/runs?per_page=100&page=${page}`;

let nextArtifactId = 1;

function artifact(name: string, runId: number, over: Record<string, unknown> = {}) {
    return {
        id: nextArtifactId++, name, size_in_bytes: 10, created_at: '2026-09-01T00:00:00Z',
        expired: false, workflow_run: { id: runId }, ...over,
    };
}

describe('GitHubArtifactsService', () => {

    let artifacts: GitHubArtifactsService;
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
        artifacts = TestBed.inject(GitHubArtifactsService);
        http = TestBed.inject(HttpTestingController);
    });

    afterEach(() => http.verify());

    /** Answers the artifact listing and the two pages of runs read for their names. */
    function answer(records: unknown[], runs: unknown[] = []): void {
        http.expectOne(ARTIFACTS).flush({ artifacts: records });
        flushMicrotasks();
        http.expectOne(RUNS(1)).flush({ workflow_runs: runs });
        flushMicrotasks();
        http.expectOne(RUNS(2)).flush({ workflow_runs: [] });
        flushMicrotasks();
    }

    it('gathers a run\'s artifacts under it, newest run first', fakeAsync(() => {
        let runs: GitHubRun[];
        artifacts.runs('c1', REPO).subscribe(r => runs = r);
        flushMicrotasks();

        answer([artifact('dist', 22), artifact('logs', 22), artifact('dist', 11)]);

        expect(runs.map(r => r.id)).toEqual([22, 11]);
        expect(runs[0].artifacts.map(a => a.name)).toEqual(['dist.zip', 'logs.zip']);
    }));

    // The folder for artifacts whose build GitHub no longer records gathers them across
    // runs, so two can arrive under one name — and a folder cannot hold one name twice:
    // both rows address the same bytes, and a copy writes one file over the other.
    it('separates two artifacts that share a name in one folder', fakeAsync(() => {
        let runs: GitHubRun[];
        artifacts.runs('c1', REPO).subscribe(r => runs = r);
        flushMicrotasks();

        answer([
            artifact('dist', 0, { id: 55, workflow_run: null }),
            artifact('dist', 0, { id: 56, workflow_run: null }),
            artifact('logs', 0, { id: 57, workflow_run: null }),
        ]);

        expect(runs[0].artifacts.map(a => a.name))
            .toEqual(['dist (55).zip', 'dist (56).zip', 'logs (57).zip']);
    }));

    // Naming only the ones that clash today would move a name under a row: 'dist.zip'
    // stops resolving the moment a second 'dist' turns up, and 'dist (55).zip' stops the
    // moment its twin expires. Both are reads of a row that is still there.
    it('names an unrecorded artifact the same way whether or not it has a twin', fakeAsync(() => {
        let alone: GitHubRun[];
        artifacts.runs('c1', REPO).subscribe(r => alone = r);
        flushMicrotasks();
        answer([artifact('dist', 0, { id: 55, workflow_run: null })]);

        expect(alone[0].artifacts.map(a => a.name)).toEqual(['dist (55).zip']);
    }));

    it('leaves a recorded run its plain names', fakeAsync(() => {
        let runs: GitHubRun[];
        artifacts.runs('c1', REPO).subscribe(r => runs = r);
        flushMicrotasks();
        answer([artifact('dist', 11, { id: 55 })], [{ id: 11, name: 'CI', run_number: 812 }]);

        expect(runs[0].artifacts.map(a => a.name)).toEqual(['dist.zip']);
    }));

    it('names an artifact the way it downloads', fakeAsync(() => {
        let runs: GitHubRun[];
        artifacts.runs('c1', REPO).subscribe(r => runs = r);
        flushMicrotasks();

        answer([artifact('dist', 11, { size_in_bytes: 4096, id: 77 })]);

        expect(runs[0].artifacts[0]).toEqual(expect.objectContaining({
            // The id, not the name, is what the download endpoint is addressed by.
            id: 77, name: 'dist.zip', size: 4096, expired: false,
        }));
    }));

    it('reads the workflow and run number when the run is in the recent window', fakeAsync(() => {
        let runs: GitHubRun[];
        artifacts.runs('c1', REPO).subscribe(r => runs = r);
        flushMicrotasks();

        answer([artifact('dist', 11)], [{ id: 11, name: 'CI', run_number: 812 }]);

        expect(runs[0].label).toBe('CI #812');
    }));

    // Naming is decoration. A run too old to appear in the window must still show its
    // artifacts, or the listing would be short with nothing saying so.
    it('still shows a run it could not name', fakeAsync(() => {
        let runs: GitHubRun[];
        artifacts.runs('c1', REPO).subscribe(r => runs = r);
        flushMicrotasks();

        answer([artifact('dist', 999)], [{ id: 11, name: 'CI', run_number: 812 }]);

        expect(runs.length).toBe(1);
        expect(runs[0].label).toBe('Run 999');
    }));

    it('leaves out a run that produced nothing', fakeAsync(() => {
        let runs: GitHubRun[];
        artifacts.runs('c1', REPO).subscribe(r => runs = r);
        flushMicrotasks();

        answer([artifact('dist', 11)], [
            { id: 11, name: 'CI', run_number: 812 },
            { id: 12, name: 'Nightly', run_number: 41 },
        ]);

        expect(runs.map(r => r.label)).toEqual(['CI #812']);
    }));

    it('carries whether an artifact has expired', fakeAsync(() => {
        let runs: GitHubRun[];
        artifacts.runs('c1', REPO).subscribe(r => runs = r);
        flushMicrotasks();

        answer([artifact('gone', 11, { expired: true })]);

        expect(runs[0].artifacts[0].expired).toBe(true);
    }));

    // Dropping it would shorten the listing with nothing on screen saying so.
    it('keeps an artifact GitHub did not attach to a run', fakeAsync(() => {
        let runs: GitHubRun[];
        artifacts.runs('c1', REPO).subscribe(r => runs = r);
        flushMicrotasks();

        answer([artifact('loose', 11, { id: 12, workflow_run: undefined })]);

        expect(runs.length).toBe(1);
        expect(runs[0].label).toBe('Run not recorded');
        // Named by its id like everything else in this folder, twin or no twin.
        expect(runs[0].artifacts.map(a => a.name)).toEqual(['loose (12).zip']);
    }));

    // Names are decoration. A blip reading them must not blank a folder whose artifacts
    // arrived perfectly well.
    it('still lists when the run names cannot be read', fakeAsync(() => {
        let runs: GitHubRun[];
        artifacts.runs('c1', REPO).subscribe(r => runs = r);
        flushMicrotasks();

        http.expectOne(ARTIFACTS).flush({ artifacts: [artifact('dist', 11)] });
        flushMicrotasks();
        // Asked for together, so the second is cancelled the moment the first fails.
        const second = http.expectOne(RUNS(2));
        http.expectOne(RUNS(1)).flush('', { status: 500, statusText: 'Server Error' });
        flushMicrotasks();

        expect(second.cancelled).toBe(true);
        expect(runs.map(r => r.label)).toEqual(['Run 11']);
    }));

    it('reads an empty body as nothing rather than failing', fakeAsync(() => {
        let runs: GitHubRun[];
        artifacts.runs('c1', REPO).subscribe(r => runs = r);
        flushMicrotasks();

        http.expectOne(ARTIFACTS).flush(null);
        flushMicrotasks();
        http.expectOne(RUNS(1)).flush(null);
        flushMicrotasks();
        http.expectOne(RUNS(2)).flush(null);
        flushMicrotasks();

        expect(runs).toEqual([]);
    }));
});
