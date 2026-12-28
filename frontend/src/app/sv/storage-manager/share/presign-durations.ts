/** How long a pre-signed link lives. S3 signs for at most seven days, which is also the default. */
export interface PresignDuration { label: string; seconds: number }

export const PRESIGN_DURATIONS: PresignDuration[] = [
    { label: '1 hour', seconds: 60 * 60 },
    { label: '2 hours', seconds: 2 * 60 * 60 },
    { label: '1 day', seconds: 24 * 60 * 60 },
    { label: '3 days', seconds: 3 * 24 * 60 * 60 },
    { label: '7 days', seconds: 7 * 24 * 60 * 60 },
];

export const DEFAULT_PRESIGN_SECONDS = 7 * 24 * 60 * 60;

export function expiresAt(seconds: number, now = Date.now()): Date {
    return new Date(now + seconds * 1000);
}
