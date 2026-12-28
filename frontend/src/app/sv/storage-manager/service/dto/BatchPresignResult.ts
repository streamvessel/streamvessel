export interface BatchPresignResult {
    key: string;
    presignedLink?: string;
    /** As `SignedLink.expirationMinutes`. */
    expirationMinutes?: number;
    error?: string;
}
