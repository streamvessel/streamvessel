import { Injectable } from '@angular/core';
import { catchError, forkJoin, map, Observable, of, shareReplay, switchMap, throwError } from 'rxjs';
import { HttpErrorResponse } from '@angular/common/http';
import { GitHubApiService } from './github-api.service';
import { UnsupportedByConnector } from '../../service/dto/unsupported-by-connector';

export interface GitHubBranch {
    name: string;
    sha: string;
    isDefault: boolean;
}

/** One row of a folder, before it becomes an ExplorerItem. Unordered: the view's own
 *  rule sorts it, so this cannot drift from what the other connector produces. */
export interface GitHubEntry {
    name: string;
    /** Repository-relative, never with a trailing slash. */
    path: string;
    isFolder: boolean;
    size?: number;
    /** Git's own name for the content. Shown in properties; not an address we build. */
    sha?: string;
}

/** A recursive listing is capped at 7 MB by GitHub, so a few of them is a lot of memory. */
const MAX_WHOLE_TREES = 4;
const MAX_LEVELS = 200;

interface RepositoryRecord {
    default_branch: string;
}

interface BranchRecord {
    name: string;
    commit: { sha: string };
}

interface TreeEntry {
    /** Full repository-relative path when read recursively, the bare name when not. */
    path: string;
    type: string;
    sha: string;
    size?: number;
}

/** The contents API's answer for one path in the `object` media type: a folder is `type: 'dir'`
 *  with its `entries`, never the bare array the default type answers it with. */
interface ContentsRecord {
    type: string;
    name: string;
    path: string;
    size?: number;
    sha?: string;
}

/** The only media type in which the contents API describes a file of 1 to 100 MB. */
const CONTENTS_OBJECT = 'application/vnd.github.object';

interface TreeResponse {
    tree: TreeEntry[];
    truncated: boolean;
}

/** Reads the `code/` surface: which branches exist, and what is in a folder of one. */
@Injectable({ providedIn: 'root' })
export class GitHubCodeService {

    /** Whole branches, by the commit they name. A tree named by its commit cannot go stale. */
    private readonly whole = new Map<string, TreeEntry[]>();
    /** One folder, by its own tree sha. How a repository too large to read whole is walked. */
    private readonly levels = new Map<string, TreeEntry[]>();
    private readonly partial = new Set<string>();
    /** Two panes opening the same folder must not both download the same tree. */
    private readonly pending = new Map<string, Observable<TreeResponse>>();

    constructor(private api: GitHubApiService) {
    }

    branches(connectionId: string, repo: string): Observable<GitHubBranch[]> {
        return forkJoin({
            record: this.api.get<RepositoryRecord>(connectionId, `/repos/${repo}`),
            list: this.branchList(connectionId, repo),
        }).pipe(map(({ record, list }) => list
            .map(b => ({ name: b.name, sha: b.commit.sha, isDefault: b.name === record.default_branch }))
            .sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.name.localeCompare(b.name))));
    }

    /** `path` is '' for the branch root, otherwise a folder path ending in '/'. */
    /**
     * Every file below a folder, however deep — what a copy of a folder walks. One read of
     * the whole tree answers it, which is why a truncated branch cannot: there the tree
     * arrives a level at a time, and walking it would cost a request per folder.
     */
    filesUnder(connectionId: string, repo: string, ref: string, path: string): Observable<GitHubEntry[]> {
        return this.shaOf(connectionId, repo, ref).pipe(
            switchMap(sha => this.partial.has(sha)
                ? throwError(() => tooLarge(repo, path))
                : this.tree(connectionId, repo, sha, true).pipe(
                    switchMap(body => body.truncated
                        ? throwError(() => tooLarge(repo, path))
                        : of(body.tree
                            .filter(e => e.type === 'blob' && e.path.startsWith(path))
                            .map(e => toEntry(e, e.path)))))));
    }

    entries(connectionId: string, repo: string, ref: string, path: string): Observable<GitHubEntry[]> {
        // Resolved every time: the tree behind a commit is fixed, but which commit a branch
        // points at is not, and a cached answer would survive someone pushing to it.
        return this.shaOf(connectionId, repo, ref).pipe(
            switchMap(sha => this.partial.has(sha)
                ? this.byLevel(connectionId, repo, sha, path)
                : this.fromWhole(connectionId, repo, sha, path)));
    }

    /** The file itself. `path` is repository-relative and may hold anything a file name can,
     *  so each segment is encoded; the ref is a sha, which never needs it. */
    text(connectionId: string, repo: string, ref: string, path: string): Observable<string> {
        return this.shaOf(connectionId, repo, ref).pipe(
            switchMap(sha => this.api.text(connectionId, contents(repo, path, sha))));
    }

    bytes(connectionId: string, repo: string, ref: string, path: string): Observable<Blob> {
        return this.shaOf(connectionId, repo, ref).pipe(
            switchMap(sha => this.api.bytes(connectionId, contents(repo, path, sha))));
    }

    /** One row out of the folder it sits in, for the properties dialog. */
    entry(connectionId: string, repo: string, ref: string,
          path: string): Observable<GitHubEntry | undefined> {
        const parent = path.slice(0, path.lastIndexOf('/') + 1);
        return this.entries(connectionId, repo, ref, parent).pipe(
            map(rows => rows.find(r => r.path === path)));
    }

    /**
     * One path, read with the contents API rather than out of its folder's listing, in the
     * `object` media type (the default one refuses a file over 1 MB). Undefined where the ref
     * holds nothing at `path`.
     *
     * Refuses with `UnsupportedByConnector`, which sends the caller to the folder's listing,
     * where the API answers for another path than the one asked (a symlink, which it follows to
     * its target's record).
     */
    item(connectionId: string, repo: string, ref: string, path: string): Observable<GitHubEntry | undefined> {
        return this.shaOf(connectionId, repo, ref).pipe(
            // Only the contents request's 404 is "nothing at `path`": the branch list's is a
            // repository that has gone, which stays an error.
            switchMap(sha => this.api.get<ContentsRecord | ContentsRecord[]>(
                connectionId, contents(repo, path, sha), CONTENTS_OBJECT).pipe(
                catchError(error => error instanceof HttpErrorResponse && error.status === 404
                    ? of(undefined)
                    : throwError(() => error)))),
            map(body => {
                if (body === undefined) {
                    return undefined;
                }
                if (Array.isArray(body)) {
                    return { name: path.slice(path.lastIndexOf('/') + 1), path, isFolder: true };
                }
                if (body.path !== path) {
                    throw new UnsupportedByConnector('item', 'github');
                }
                return body.type === 'dir'
                    ? { name: body.name, path: body.path, isFolder: true, sha: body.sha }
                    : { name: body.name, path: body.path, isFolder: false, size: body.size, sha: body.sha };
            }));
    }

    private branchList(connectionId: string, repo: string): Observable<BranchRecord[]> {
        return this.api.drain<BranchRecord, BranchRecord[]>(
            connectionId, `/repos/${repo}/branches`, b => b);
    }

    private shaOf(connectionId: string, repo: string, ref: string): Observable<string> {
        return this.branchList(connectionId, repo).pipe(switchMap(list => {
            const found = list.find(b => b.name === ref);
            return found ? of(found.commit.sha) : throwError(() => new Error(`${repo} has no branch '${ref}'`));
        }));
    }

    private fromWhole(connectionId: string, repo: string, sha: string,
                      path: string): Observable<GitHubEntry[]> {
        const held = this.whole.get(sha);
        if (held) {
            return of(under(held, path));
        }
        return this.tree(connectionId, repo, sha, true).pipe(switchMap(body => {
            // A partial listing would show a short folder with nothing saying so.
            if (body.truncated) {
                this.partial.add(sha);
                return this.byLevel(connectionId, repo, sha, path);
            }
            remember(this.whole, sha, body.tree, MAX_WHOLE_TREES);
            return of(under(body.tree, path));
        }));
    }

    // One request per folder instead of one per repository. Every step is addressed by a
    // sha, so nothing here has to put a folder name into a URL.
    private byLevel(connectionId: string, repo: string, rootSha: string,
                    path: string): Observable<GitHubEntry[]> {
        const names = path.split('/').filter(Boolean);
        const descend = names.reduce<Observable<{ sha: string; prefix: string }>>((acc$, name) => acc$.pipe(
            switchMap(({ sha, prefix }) => this.level(connectionId, repo, sha, prefix).pipe(switchMap(entries => {
                const child = entries.find(e => e.path === name && e.type === 'tree');
                return child ? of({ sha: child.sha, prefix: prefix + name + '/' })
                    : throwError(() => new Error(`${repo} has no folder '${path}'`));
            })))), of({ sha: rootSha, prefix: '' }));
        return descend.pipe(
            switchMap(({ sha, prefix }) => this.level(connectionId, repo, sha, prefix)),
            map(entries => entries.map(e => toEntry(e, path + e.path))));
    }

    private level(connectionId: string, repo: string, sha: string,
                  prefix: string): Observable<TreeEntry[]> {
        const held = this.levels.get(sha);
        if (held) {
            return of(held);
        }
        return this.tree(connectionId, repo, sha, false).pipe(switchMap(body => {
            if (body.truncated) {
                return throwError(() => tooLarge(repo, prefix));
            }
            remember(this.levels, sha, body.tree, MAX_LEVELS);
            return of(body.tree);
        }));
    }

    private tree(connectionId: string, repo: string, sha: string,
                 recursive: boolean): Observable<TreeResponse> {
        const key = `${repo}@${sha}${recursive ? '?r' : ''}`;
        const held = this.pending.get(key);
        if (held) {
            return held;
        }
        const request = this.api.get<TreeResponse>(
            connectionId, `/repos/${repo}/git/trees/${sha}${recursive ? '?recursive=1' : ''}`,
        ).pipe(
            // HttpClient yields null for an empty 200 body.
            map(body => body ?? { tree: [], truncated: false }),
            finalizeKey(this.pending, key),
            shareReplay(1),
        );
        this.pending.set(key, request);
        return request;
    }
}

/** The entries directly inside `path`, out of a whole-branch listing. */
function under(entries: TreeEntry[], path: string): GitHubEntry[] {
    return entries.reduce<GitHubEntry[]>((rows, entry) => {
        if (entry.path.startsWith(path)) {
            const name = entry.path.slice(path.length);
            if (name && !name.includes('/')) {
                rows.push(toEntry(entry, entry.path));
            }
        }
        return rows;
    }, []);
}

function toEntry(entry: TreeEntry, path: string): GitHubEntry {
    const isFolder = entry.type === 'tree';
    return {
        name: path.slice(path.lastIndexOf('/') + 1),
        path,
        isFolder,
        size: isFolder ? undefined : entry.size,
        sha: entry.sha,
    };
}

// prefix is the folder that overflowed, not the one being searched for.
function tooLarge(repo: string, prefix: string): Error {
    const folder = prefix.replace(/\/$/, '');
    return new Error(folder
        ? `${repo}'s folder '${folder}' is too large to list`
        : `${repo} is too large to list`);
}

function contents(repo: string, path: string, sha: string): string {
    const encoded = path.split('/').map(encodeURIComponent).join('/');
    return `/repos/${repo}/contents/${encoded}?ref=${sha}`;
}

/** Keeps the most recently read, so a long session cannot hold every tree it ever opened. */
function remember<T>(held: Map<string, T>, key: string, value: T, cap: number): void {
    held.set(key, value);
    while (held.size > cap) {
        held.delete(held.keys().next().value);
    }
}

function finalizeKey<T>(pending: Map<string, unknown>, key: string) {
    return (source: Observable<T>): Observable<T> => new Observable<T>(subscriber => {
        const sub = source.subscribe({
            next: v => subscriber.next(v),
            error: e => { pending.delete(key); subscriber.error(e); },
            complete: () => { pending.delete(key); subscriber.complete(); },
        });
        return () => sub.unsubscribe();
    });
}
