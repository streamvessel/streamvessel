/** One multipart upload S3 reports as in progress. Everything here is what ListMultipartUploads
 *  says; whether it is abandoned is the caller's reading of `initiated`. */
export interface UnfinishedUpload {
    bucket: string;
    /** Absolute key, as S3 reports it. Views relativize through toRelativeKey. */
    key: string;
    uploadId: string;
    /** ISO 8601, S3's Initiated. */
    initiated: string;
    storageClass?: string;
    initiator?: string;
}

/** What ListParts adds, on demand: one call per upload. */
export interface UnfinishedUploadParts {
    partCount: number;
    bytes: number;
    /** ISO 8601, the newest part's LastModified. Absent when no part has landed. */
    lastPartAt?: string;
}
