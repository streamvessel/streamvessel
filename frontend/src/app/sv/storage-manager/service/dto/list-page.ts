import { S3Object } from './s3-object';

/**
 * One page of a listing. The emission contract — who drains, and what
 * `nextContinuationToken` may and may not be used for — is documented on
 * `S3Service.listFilesWithCommonPrefixPaged` and `S3Service.listFolderPage`. Read it before using
 * either field.
 */
/** What one `S3Service.listFolderPage` call asks for. */
export interface FolderPageOptions {
    /** Sub-folders only; the page's files are dropped. */
    foldersOnly?: boolean;
    /** The previous page's `nextContinuationToken`; absent for the first page. */
    token?: string;
    /**
     * List the folder from its history (ListObjectVersions with a delimiter), deleted files
     * included. Its token is the version cursor, never a ListObjectsV2 continuation token.
     */
    includeDeleted?: boolean;
}

export interface ListPage {
    files: S3Object[];
    /**
     * S3's continuation token for the page after this one; absent on the final
     * page. `BucketSearchService` stashes it as a resume point, but that is one
     * caller's use of it, not what its presence means.
     */
    nextContinuationToken?: string;
}
