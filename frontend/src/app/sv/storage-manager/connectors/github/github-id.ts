/** The three folders a repository shows. None of them exists on GitHub. */
export type GitHubSurface = 'code' | 'releases' | 'artifacts';

export const GITHUB_SURFACES: readonly GitHubSurface[] = ['code', 'releases', 'artifacts'];

/** An id is relative to the repository, which the scope's rootId names. */
export interface GitHubId {
    surface: GitHubSurface;
    /** Branch or tag. Absent at the surface folder itself. */
    ref?: string;
    /** Path under the ref, with a trailing '/' for a folder. Absent at the ref folder. */
    path?: string;
}

export function surfaceFolderId(surface: GitHubSurface): string {
    return `${surface}/`;
}

/** Only this segment is encoded: a branch or tag may contain '/', which would otherwise
 *  make 'code/feature/x/a.ts' name either branch and raise no error either way. */
export function refFolderId(surface: GitHubSurface, ref: string): string {
    return `${surface}/${encodeURIComponent(ref)}/`;
}

export function childId(parentId: string, name: string, isFolder: boolean): string {
    const parent = parseGitHubId(parentId);
    // A child of a surface folder IS a branch or tag, and concatenating one here would
    // rebuild the ambiguity refFolderId exists to remove. A ref is always a folder.
    if (parent && parent.ref === undefined) {
        return refFolderId(parent.surface, name);
    }
    return parentId + name + (isFolder ? '/' : '');
}

export function parseGitHubId(id: string): GitHubId | null {
    const segments = id.split('/');
    const surface = GITHUB_SURFACES.find(s => s === segments[0]);
    if (!surface) {
        return null;
    }
    // 'code/' splits to ['code', ''], so an empty second segment is the surface folder.
    if (!segments[1]) {
        return { surface };
    }
    let ref: string;
    try {
        ref = decodeURIComponent(segments[1]);
    } catch {
        // Not an id this scheme produced, so it names nothing we can act on.
        return null;
    }
    const path = segments.slice(2).join('/');
    return path ? { surface, ref, path } : { surface, ref };
}
