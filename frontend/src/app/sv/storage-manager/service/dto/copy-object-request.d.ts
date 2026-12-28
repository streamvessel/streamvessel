interface CopyObjectRequest {
    sourceBucket: string;
    sourceKey: string;
    destinationBucket: string;
    destinationKey: string;
    deleteAfterCopy: boolean;
}
