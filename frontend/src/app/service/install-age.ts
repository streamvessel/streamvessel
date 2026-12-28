const SECOND_MS = 1000;
const DAY_MS = 24 * 60 * 60 * SECOND_MS;

/**
 * How long ago the app was installed, in coarse buckets, so GA4 gets a bounded value rather
 * than a timestamp. The first day is `0`.
 */
export type DaysSinceInstall = '0' | '1' | '2-7' | '8-30' | '31+';

/** Whole seconds since `installAt`; a clock set back reads 0, never negative. */
export function secsSinceInstall(installAt: number, now = Date.now()): number {
    return Math.max(0, Math.floor((now - installAt) / SECOND_MS));
}

export function daysSinceInstall(installAt: number, now = Date.now()): DaysSinceInstall {
    const days = Math.max(0, Math.floor((now - installAt) / DAY_MS));
    if (days === 0) return '0';
    if (days === 1) return '1';
    if (days <= 7) return '2-7';
    if (days <= 30) return '8-30';
    return '31+';
}
