/** Which clock the activity log's times are shown on. */
export type TimeZoneChoice = 'local' | 'utc';

/** A clock the helpers can read: the user's choice, or a named zone such as "America/Los_Angeles". */
export type Clock = TimeZoneChoice | `${string}/${string}`;

const RELATIVE = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });

/** Built once per shape and clock: building a formatter costs far more than using it, and every
 *  row formats on every pass. */
function formatter(locale: string, options: Intl.DateTimeFormatOptions): (zone: Clock) => Intl.DateTimeFormat {
    const built = new Map<Clock, Intl.DateTimeFormat>();
    return zone => {
        let format = built.get(zone);
        if (!format) {
            const timeZone = zone === 'local' ? undefined : zone === 'utc' ? 'UTC' : zone;
            format = new Intl.DateTimeFormat(locale, { ...options, timeZone });
            built.set(zone, format);
        }
        return format;
    };
}

const FULL = formatter('en', {
    year: 'numeric', month: 'short', day: 'numeric',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});
const CLOCK = formatter('en', { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const DAY = formatter('en', { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' });
const DAY_KEY = formatter('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' });

const DAY_MS = 86_400_000;

const STEPS: { unit: Intl.RelativeTimeFormatUnit; ms: number }[] = [
    { unit: 'year', ms: 365 * DAY_MS },
    { unit: 'month', ms: 30 * DAY_MS },
    { unit: 'week', ms: 7 * DAY_MS },
    { unit: 'hour', ms: 3_600_000 },
    { unit: 'minute', ms: 60_000 },
];

/**
 * "just now", "5 minutes ago", "yesterday", "3 weeks ago". Minutes and hours only within today on
 * the chosen clock; an earlier row counts calendar days, as the day headings do, so a row at 22:13
 * under "Yesterday" reads "yesterday", never "3 hours ago".
 */
export function relativeTime(iso: string, now: Date, zone: Clock = 'local'): string {
    const elapsed = now.getTime() - new Date(iso).getTime();
    if (Math.abs(elapsed) < 45_000) return 'just now';
    if (elapsed > 0 && elapsed < 7 * DAY_MS) {
        const days = calendarDaysBetween(iso, now.toISOString(), zone);
        if (days > 0) return RELATIVE.format(-days, 'day');
    }
    for (const step of STEPS) {
        if (Math.abs(elapsed) >= step.ms) return RELATIVE.format(-Math.round(elapsed / step.ms), step.unit);
    }
    return RELATIVE.format(-Math.round(elapsed / 60_000), 'minute');
}

/** The full date and time to the second, on the chosen clock; UTC says so. */
export function absoluteTime(iso: string, zone: Clock): string {
    const text = FULL(zone).format(new Date(iso));
    return zone === 'utc' ? `${text} UTC` : text;
}

/** The time on its own, for a row whose day a group heading already gives. */
export function timeOfDay(iso: string, zone: Clock): string {
    return CLOCK(zone).format(new Date(iso));
}

/** The calendar day a row falls on, for grouping: "Today", "Yesterday" or "Mon, Dec 14, 2026". */
export function dayHeading(iso: string, zone: Clock, now: Date): string {
    const key = dayKey(iso, zone);
    if (key === dayKey(now.toISOString(), zone)) return 'Today';
    if (key === dayKey(new Date(now.getTime() - DAY_MS).toISOString(), zone)) return 'Yesterday';
    return DAY(zone).format(new Date(iso));
}

/** The rows that open a new day, newest first, each with its day's heading. */
export function dayStarts<T>(rows: readonly T[], at: (row: T) => string, zone: Clock, now: Date): Map<T, string> {
    const starts = new Map<T, string>();
    let previous = '';
    for (const row of rows) {
        const key = dayKey(at(row), zone);
        if (key !== previous) starts.set(row, dayHeading(at(row), zone, now));
        previous = key;
    }
    return starts;
}

/** How many calendar days on the chosen clock lie from `from` to `to`. */
function calendarDaysBetween(from: string, to: string, zone: Clock): number {
    const midnight = (iso: string) => Date.parse(`${dayKey(iso, zone)}T00:00:00Z`);
    return Math.round((midnight(to) - midnight(from)) / DAY_MS);
}

/** `yyyy-mm-dd` of the day on the chosen clock, to compare rows by day. */
export function dayKey(iso: string, zone: Clock): string {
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
