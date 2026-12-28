import { Injectable } from '@angular/core';
import { map, Observable } from 'rxjs';
import { GitHubApiService } from './github-api.service';

export interface GitHubRelease {
    /** The folder's identity. A tag can be blank on a draft, and two drafts can share one. */
    id: number;
    tag: string;
    /** What the user reads: the tag, plus a note when the release is not a plain published one. */
    label: string;
    /** So the date column can sort what the name column cannot. */
    publishedAt?: string;
    /** The release's page on github.com: a draft's is `untagged-…`, not its tag. */
    htmlUrl?: string;
    assets: GitHubAsset[];
}

export interface GitHubAsset {
    /** What the download endpoint is addressed by; the name is not enough. */
    id: number;
    name: string;
    size: number;
    updatedAt: string;
    contentType?: string;
    downloadCount?: number;
}

interface AssetRecord {
    id: number;
    name: string;
    size: number;
    updated_at: string;
    content_type?: string;
    download_count?: number;
}

interface ReleaseRecord {
    id: number;
    tag_name: string;
    published_at?: string;
    html_url?: string;
    draft: boolean;
    prerelease: boolean;
    assets: AssetRecord[];
}

/** Reads the `releases/` surface: which releases exist, and what each one ships. */
@Injectable({ providedIn: 'root' })
export class GitHubReleasesService {

    constructor(private api: GitHubApiService) {
    }

    releases(connectionId: string, repo: string): Observable<GitHubRelease[]> {
        return this.api.drain<ReleaseRecord, ReleaseRecord[]>(
            connectionId, `/repos/${repo}/releases`, b => b,
        ).pipe(map(list => list.map(toRelease)));
    }

    /** One release, so opening a folder does not re-read every release in the repository. */
    release(connectionId: string, repo: string, id: number): Observable<GitHubRelease> {
        return this.api.get<ReleaseRecord>(connectionId, `/repos/${repo}/releases/${id}`)
            .pipe(map(toRelease));
    }
}

function toRelease(record: ReleaseRecord): GitHubRelease {
    // A draft's assets are real, and this label is the only thing saying it is a draft.
    const note = record.draft ? ' (draft)' : record.prerelease ? ' (pre-release)' : '';
    return {
        id: record.id,
        tag: record.tag_name,
        label: (record.tag_name || 'Untitled draft') + note,
        publishedAt: record.published_at,
        ...(record.html_url ? { htmlUrl: record.html_url } : {}),
        assets: (record.assets ?? []).map(a => ({
            id: a.id, name: a.name, size: a.size, updatedAt: a.updated_at,
            contentType: a.content_type, downloadCount: a.download_count,
        })),
    };
}
