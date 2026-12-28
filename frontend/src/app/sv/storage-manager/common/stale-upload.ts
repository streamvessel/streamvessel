/** An unfinished upload this old is flagged, counted and offered to the bulk abort. */
export const STALE_UPLOAD_DAYS = 7;
/** Younger than this, an upload may still be running somewhere this app cannot see. */
export const RECENT_UPLOAD_HOURS = 24;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

function elapsedMs(initiated: string, now: number): number {
    const started = Date.parse(initiated);
    // Unparsable reads as "just now": the safer side for anything that might abort it.
    return Number.isNaN(started) ? 0 : Math.max(0, now - started);
}

/** Whole hours since `initiated`, never negative: a clock ahead of S3 reads as zero. */
export function ageHours(initiated: string, now: number = Date.now()): number {
    return Math.floor(elapsedMs(initiated, now) / HOUR_MS);
}

export function ageDays(initiated: string, now: number = Date.now()): number {
    return Math.floor(elapsedMs(initiated, now) / DAY_MS);
}

export function isStale(initiated: string, now: number = Date.now()): boolean {
    return ageDays(initiated, now) >= STALE_UPLOAD_DAYS;
}

export function isRecent(initiated: string, now: number = Date.now()): boolean {
    return ageHours(initiated, now) < RECENT_UPLOAD_HOURS;
}
