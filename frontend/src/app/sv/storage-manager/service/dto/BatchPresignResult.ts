export interface BatchPresignResult {
    key: string;
    presignedLink?: string;
    expirationMinutes?: number;
    error?: string;
}
