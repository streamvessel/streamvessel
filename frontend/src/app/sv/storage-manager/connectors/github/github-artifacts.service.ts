import { Injectable } from '@angular/core';
import { catchError, forkJoin, map, mergeMap, Observable, of, range, toArray } from 'rxjs';
import { GitHubApiService } from './github-api.service';

/** One workflow run that produced something, and what it produced. */
export interface GitHubRun {
    /** The run's own id, which is what an id is built from. */
    id: number;
    /** What the user reads: the workflow and its run number when known, the id when not. */
    label: string;
    /** The newest artifact's date, so the date column can sort what the name cannot. */
    createdAt?: string;
    artifacts: GitHubArtifact[];
}

export interface GitHubArtifact {
    /** What the download endpoint is addressed by; the name is not enough. */
    id: number;
    /** GitHub stores the name without a suffix; every artifact downloads as a zip. */
    name: string;
    size: number;
    createdAt: string;
    expired: boolean;
    expiresAt?: string;
}

/**
 * Runs are read only to name the folders. Artifacts last 90 days, so the recent window
 * covers them, and one whose run falls outside it is labelled by id rather than dropped.
 */
const RUN_PAGES = 2;
/** No run has this id, so it cannot collide with a real one. */
export const UNATTRIBUTED_RUN = 0;
const PAGE_SIZE = 100;

interface ArtifactRecord {
    id: number;
    name: string;
    size_in_bytes: number;
    created_at: string;
    expires_at?: string;
    expired: boolean;
    workflow_run?: { id: number };
}

interface ArtifactsPage {
    artifacts: ArtifactRecord[];
}

interface RunRecord {
    id: number;
    name?: string;
    run_number?: number;
}

interface RunsPage {
    workflow_runs: RunRecord[];
}

/** Reads the `artifacts/` surface: which runs left something behind, and what. */
@Injectable({ providedIn: 'root' })
export class GitHubArtifactsService {

    constructor(private api: GitHubApiService) {
    }

    /** A run that produced nothing never appears. */
    runs(connectionId: string, repo: string): Observable<GitHubRun[]> {
        return forkJoin({
            artifacts: this.api.drain<ArtifactRecord, ArtifactsPage>(
                connectionId, `/repos/${repo}/actions/artifacts`, b => b.artifacts),
            // Names are decoration, so a failure here must not blank the whole folder.
            named: this.runNames(connectionId, repo).pipe(catchError(() => of(new Map<number, string>()))),
        }).pipe(map(({ artifacts, named }) => group(artifacts, named)));
    }

    /** One run's artifacts, so opening a folder does not re-read the whole repository. */
    artifactsOf(connectionId: string, repo: string, runId: number): Observable<GitHubArtifact[]> {
        return this.api.drain<ArtifactRecord, ArtifactsPage>(
            connectionId, `/repos/${repo}/actions/runs/${runId}/artifacts`, b => b.artifacts,
        ).pipe(map(list => list.map(toArtifact)));
    }

    private runNames(connectionId: string, repo: string): Observable<Map<number, string>> {
        // mergeMap, not switchMap: the pages are asked for together, and switching would
        // cancel the first the moment the second was requested.
        return range(1, RUN_PAGES).pipe(
            mergeMap(page => this.api.get<RunsPage>(
                connectionId, `/repos/${repo}/actions/runs?per_page=${PAGE_SIZE}&page=${page}`)),
            toArray(),
            map(pages => new Map(pages
                .flatMap(page => page?.workflow_runs ?? [])
                .filter(run => run.name)
                .map(run => [run.id, `${run.name} #${run.run_number}`]))),
        );
    }
}

// Built from the artifacts rather than the runs, so the listing cannot be short: every
// artifact GitHub reports gets a folder, named or not.
function group(artifacts: ArtifactRecord[], named: Map<number, string>): GitHubRun[] {
    const runs = new Map<number, GitHubRun>();
    for (const record of artifacts) {
        // GitHub can leave the run off an artifact. Dropping it would shorten the listing
        // with nothing on screen saying so, so it gets a folder that admits what is missing.
        const id = record.workflow_run?.id ?? UNATTRIBUTED_RUN;
        const run = runs.get(id) ?? {
            id,
            label: id === UNATTRIBUTED_RUN ? 'Run not recorded' : named.get(id) ?? `Run ${id}`,
            createdAt: record.created_at,
            artifacts: [],
        };
        run.artifacts.push(toArtifact(record));
        runs.set(id, run);
    }
    // Only this folder: it gathers artifacts from every run, so two can share a name.
    runs.get(UNATTRIBUTED_RUN)?.artifacts.forEach(stampId);
    return [...runs.values()];
}

/**
 * Every artifact here is named by its id, not only the ones that clash today. A name that
 * depended on which duplicates happened to be listed would move under a row — when the
 * other copy expired, or when a second one appeared — and stop addressing what was read.
 */
function stampId(artifact: GitHubArtifact): void {
    artifact.name = artifact.name.replace(/\.zip$/, ` (${artifact.id}).zip`);
}

function toArtifact(record: ArtifactRecord): GitHubArtifact {
    return {
        id: record.id,
        // GitHub stores the name without a suffix; every artifact downloads as a zip.
        name: `${record.name}.zip`,
        size: record.size_in_bytes,
        createdAt: record.created_at,
        expired: record.expired,
        expiresAt: record.expires_at,
    };
}
