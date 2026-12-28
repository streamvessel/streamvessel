import { encodePathSegments } from '../../common/encode-path-segments';
import { LocationAddresses } from '../location-addresses';
import { parseGitHubId } from './github-id';
import { UNATTRIBUTED_RUN } from './github-artifacts.service';

/**
 * A GitHub folder as the page that shows the same thing on github.com, and the repository's
 * name. Built from the id alone, except a release, which the id names by a number: `releaseUrl`
 * is the page GitHub gave that release (a draft's is not its tag's), and without one a release
 * has no address. Nor do the artifacts GitHub left outside any run.
 */
export function gitHubLocationAddresses(repo: string, folderId: string, releaseUrl?: string): LocationAddresses | undefined {
    const repoUrl = `https://github.com/${repo}`;
    const id = parseGitHubId(folderId);
    let url: string | undefined;
    let path: string | undefined;
    if (folderId === '') {
        url = repoUrl;
    } else if (id?.surface === 'code') {
        path = id.path;
        url = id.ref === undefined
            ? `${repoUrl}/branches`
            : `${repoUrl}/tree/${encodePathSegments(id.ref)}${path ? `/${encodePathSegments(path.replace(/\/$/, ''))}` : ''}`;
    } else if (id?.surface === 'releases') {
        url = id.ref === undefined ? `${repoUrl}/releases` : releaseUrl;
    } else if (id?.surface === 'artifacts') {
        url = id.ref === undefined ? `${repoUrl}/actions`
            : Number(id.ref) !== UNATTRIBUTED_RUN ? `${repoUrl}/actions/runs/${encodeURIComponent(id.ref)}` : undefined;
    }
    if (!url) {
        return undefined;
    }
    return {
        full: { text: url, label: 'Copy URL' },
        ...(path ? { key: { text: path, label: 'Copy folder path' } } : {}),
        root: { text: repo, label: 'Copy repository name' },
    };
}
