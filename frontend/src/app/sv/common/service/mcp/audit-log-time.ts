/** Which clock the activity log's times are shown on. */
export type TimeZoneChoice = 'local' | 'utc';

const RELATIVE = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });

/** Built once per shape and clock: building a formatter costs far more than using it, and every
 *  row formats on every pass. */
function formatter(locale: string, options: Intl.DateTimeFormatOptions): (zone: TimeZoneChoice) => Intl.DateTimeFormat {
    const local = new Intl.DateTimeFormat(locale, options);
    const utc = new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' });
    return zone => zone === 'utc' ? utc : local;
}

const FULL = formatter('en', {
    year: 'numeric', month: 'short', day: 'numeric',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});
const CLOCK = formatter('en', { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const DAY = formatter('en', { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' });
const DAY_KEY = formatter('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' });

const STEPS: { unit: Intl.RelativeTimeFormatUnit; ms: number }[] = [
    { unit: 'year', ms: 365 * 86_400_000 },
    { unit: 'month', ms: 30 * 86_400_000 },
    { unit: 'week', ms: 7 * 86_400_000 },
    { unit: 'day', ms: 86_400_000 },
    { unit: 'hour', ms: 3_600_000 },
    { unit: 'minute', ms: 60_000 },
];

/** "just now", "5 minutes ago", "yesterday", "3 weeks ago". */
export function relativeTime(iso: string, now: Date): string {
    const elapsed = now.getTime() - new Date(iso).getTime();
    if (Math.abs(elapsed) < 45_000) return 'just now';
    for (const step of STEPS) {
        if (Math.abs(elapsed) >= step.ms) {
            return RELATIVE.format(-Math.round(elapsed / step.ms), step.unit);
        }
    }
    return RELATIVE.format(-Math.round(elapsed / 60_000), 'minute');
}

/** The full date and time to the second, on the chosen clock; UTC says so. */
export function absoluteTime(iso: string, zone: TimeZoneChoice): string {
    const text = FULL(zone).format(new Date(iso));
    return zone === 'utc' ? `${text} UTC` : text;
}

/** The time on its own, for a row whose day a group heading already gives. */
export function timeOfDay(iso: string, zone: TimeZoneChoice): string {
    return CLOCK(zone).format(new Date(iso));
}

/** The calendar day a row falls on, for grouping: "Today", "Yesterday" or "Mon, Dec 14, 2026". */
export function dayHeading(iso: string, zone: TimeZoneChoice, now: Date): string {
    const key = dayKey(iso, zone);
    if (key === dayKey(now.toISOString(), zone)) return 'Today';
    if (key === dayKey(new Date(now.getTime() - 86_400_000).toISOString(), zone)) return 'Yesterday';
    return DAY(zone).format(new Date(iso));
}

/** `yyyy-mm-dd` of the day on the chosen clock, to compare rows by day. */
export function dayKey(iso: string, zone: TimeZoneChoice): string {
    const parts = DAY_KEY(zone).formatToParts(new Date(iso));
    const part = (type: string) => parts.find(p => p.type === type)?.value ?? '';
    return `${part('year')}-${part('month')}-${part('day')}`;
}

/** "120 ms", "1.4 s", "2 min 5 s". */
export function durationLabel(ms: number): string {
    if (ms < 1000) return `${ms} ms`;
    if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
    const minutes = Math.floor(ms / 60_000);
    const seconds = Math.round((ms % 60_000) / 1000);
    return seconds ? `${minutes} min ${seconds} s` : `${minutes} min`;
}
