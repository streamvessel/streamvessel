import { ObjectMetadata } from '../../service/dto/ObjectMetadata';
import { GitHubEntry } from './github-code.service';
import { GitHubAsset } from './github-releases.service';
import { GitHubArtifact } from './github-artifacts.service';
import { LfsPointer } from './github-api.service';
import { readOnlyProperties } from '../properties-pairs';

/** `lfs` is the pointer the file turned out to be, whose size is the real one. */
export function codeProperties(entry: GitHubEntry, branch: string,
                               lfs?: LfsPointer | null): ObjectMetadata {
    return readOnlyProperties([
        ['Path', entry.path],
        ['Branch', branch],
        ['Size', lfs ? lfs.size : entry.size],
        ['Stored in', lfs ? 'Git LFS' : undefined],
        // Git's own name for the content, which is what a reviewer would paste elsewhere.
        ['Blob', entry.sha],
    ]);
}

export function assetProperties(asset: GitHubAsset): ObjectMetadata {
    return readOnlyProperties([
        ['Size', asset.size],
        ['Content type', asset.contentType],
        ['Downloads', asset.downloadCount],
        // GitHub's updated_at, which moves if the asset is replaced, so not 'Uploaded'.
        ['Updated', asset.updatedAt],
    ]);
}

export function artifactProperties(artifact: GitHubArtifact): ObjectMetadata {
    return readOnlyProperties([
        ['Size', artifact.size],
        ['Created', artifact.createdAt],
        [artifact.expired ? 'Expired' : 'Expires', artifact.expiresAt],
        ['Still available', artifact.expired ? 'No' : 'Yes'],
    ]);
}
