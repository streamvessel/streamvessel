import { AuditLogEntry, AuditLogQuery, AuditOutcome } from '../dto/AuditLog';
import { TimeZoneChoice } from './audit-log-time';

/** The time ranges the page offers. Every preset but `custom` runs up to now. */
export type TimePreset = 'hour' | 'day' | 'week' | 'month' | 'quarter' | 'custom';

export const TIME_PRESETS: { value: TimePreset; label: string }[] = [
    { value: 'hour', label: 'Last hour' },
    { value: 'day', label: 'Last 24 hours' },
    { value: 'week', label: 'Last 7 days' },
    { value: 'month', label: 'Last 30 days' },
    { value: 'quarter', label: 'Last 90 days' },
    { value: 'custom', label: 'Custom range' },
];

const PRESET_MS: Record<Exclude<TimePreset, 'custom'>, number> = {
    hour: 3_600_000,
    day: 86_400_000,
    week: 7 * 86_400_000,
    month: 30 * 86_400_000,
    quarter: 90 * 86_400_000,
};

/** The row's outcome as the page says it: never a colour alone. */
export const OUTCOMES: { value: AuditOutcome; label: string; severity: 'success' | 'danger' | 'warn'; hint: string }[] = [
    { value: 'OK', label: 'Succeeded', severity: 'success', hint: 'The call ran and answered.' },
    { value: 'ERROR', label: 'Failed', severity: 'danger', hint: 'The call ran and reported a failure to the app.' },
    { value: 'REFUSED', label: 'Refused', severity: 'warn', hint: 'Not run: the rate limit refused it.' },
];

/** In the token filter, the rows no token wrote (changes made on the web, such as a trusted redirect). */
export const WITHOUT_TOKEN = 'none';

/** What the reader chose on the page. Kept in the tab's storage, never in the URL. */
export interface AuditLogFilter {
    preset: TimePreset;
    /** Local calendar days, `yyyy-mm-dd`, both inclusive; read only for `custom`. */
    customFrom: string | null;
    customTo: string | null;
    outcomes: AuditOutcome[];
    actions: string[];
    tokenIds: string[];
    connectionIds: string[];
    bucket: string | null;
    search: string;
}

export function defaultFilter(): AuditLogFilter {
    return {
        preset: 'month', customFrom: null, customTo: null,
        outcomes: [], actions: [], tokenIds: [], connectionIds: [], bucket: null, search: '',
    };
}

/** The server query at `now`. A custom range runs from its first day's midnight to the midnight
 *  after its last, on the clock shown; with no end it runs to now. */
export function toQuery(filter: AuditLogFilter, now: Date, zone: TimeZoneChoice = 'local'): AuditLogQuery {
    const query: AuditLogQuery = {
        from: rangeStart(filter, now, zone).toISOString(),
        actions: [...filter.actions],
        outcomes: [...filter.outcomes],
        tokenIds: [...filter.tokenIds],
        connectionIds: [...filter.connectionIds],
    };
    const end = rangeEnd(filter, zone);
    if (end) query.to = end.toISOString();
    if (filter.bucket) query.bucket = filter.bucket;
    const search = filter.search.trim();
    if (search) query.search = search;
    return query;
}

function rangeStart(filter: AuditLogFilter, now: Date, zone: TimeZoneChoice): Date {
    if (filter.preset === 'custom') {
        const day = parseDay(filter.customFrom);
        if (day) return midnight(day, 0, zone);
        return new Date(now.getTime() - PRESET_MS.month);
    }
    return new Date(now.getTime() - PRESET_MS[filter.preset]);
}

function rangeEnd(filter: AuditLogFilter, zone: TimeZoneChoice): Date | null {
    if (filter.preset !== 'custom') return null;
    const day = parseDay(filter.customTo);
    if (!day) return null;
    return midnight(day, 1, zone);
}

/** Midnight `addDays` after a calendar day, on the chosen clock. */
function midnight(day: Date, addDays: number, zone: TimeZoneChoice): Date {
    return zone === 'utc'
        ? new Date(Date.UTC(day.getFullYear(), day.getMonth(), day.getDate() + addDays))
        : new Date(day.getFullYear(), day.getMonth(), day.getDate() + addDays);
}

/** A local `yyyy-mm-dd` as that day's local midnight; null when absent or malformed. */
export function parseDay(value: string | null): Date | null {
    const match = value ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) : null;
    if (!match) return null;
    return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
}

/** A date's local calendar day as `yyyy-mm-dd`. */
export function formatDay(date: Date): string {
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${date.getFullYear()}-${month}-${day}`;
}

export type FilterChipKind = 'outcome' | 'action' | 'token' | 'connection' | 'bucket' | 'search';

export interface FilterChip {
    kind: FilterChipKind;
    value: string;
    label: string;
}

/** What the page knows to call a token or connection; an unknown id is shown as unknown. */
export interface AuditLogNamesKnown {
    tokens: Record<string, string>;
    connections: Record<string, string>;
}

/** One removable chip per value the filter narrows by, time aside. */
export function chipsOf(filter: AuditLogFilter, names: AuditLogNamesKnown): FilterChip[] {
    const chips: FilterChip[] = [];
    for (const outcome of filter.outcomes) {
        chips.push({ kind: 'outcome', value: outcome, label: `Result: ${outcomeOption(outcome).label}` });
    }
    for (const action of filter.actions) {
        chips.push({ kind: 'action', value: action, label: `Action: ${actionLabel(action)}` });
    }
    for (const tokenId of filter.tokenIds) {
        const name = tokenId === WITHOUT_TOKEN ? MADE_ON_WEB : names.tokens[tokenId] ?? UNKNOWN_APP;
        chips.push({ kind: 'token', value: tokenId, label: `App: ${name}` });
    }
    for (const connectionId of filter.connectionIds) {
        chips.push({
            kind: 'connection', value: connectionId,
            label: `Connection: ${names.connections[connectionId] ?? DELETED_CONNECTION}`,
        });
    }
    if (filter.bucket) chips.push({ kind: 'bucket', value: filter.bucket, label: `Bucket: ${filter.bucket}` });
    const search = filter.search.trim();
    if (search) chips.push({ kind: 'search', value: search, label: `Contains: ${search}` });
    return chips;
}

/** The filter without one chip's value. */
export function withoutChip(filter: AuditLogFilter, chip: FilterChip): AuditLogFilter {
    switch (chip.kind) {
        case 'outcome': return { ...filter, outcomes: filter.outcomes.filter(value => value !== chip.value) };
        case 'action': return { ...filter, actions: filter.actions.filter(value => value !== chip.value) };
        case 'token': return { ...filter, tokenIds: filter.tokenIds.filter(value => value !== chip.value) };
        case 'connection':
            return { ...filter, connectionIds: filter.connectionIds.filter(value => value !== chip.value) };
        case 'bucket': return { ...filter, bucket: null };
        case 'search': return { ...filter, search: '' };
    }
}

/** The filter with only its time range kept. */
export function withoutNarrowing(filter: AuditLogFilter): AuditLogFilter {
    return { ...defaultFilter(), preset: filter.preset, customFrom: filter.customFrom, customTo: filter.customTo };
}

export const MADE_ON_WEB = 'Made on the web';
export const UNKNOWN_APP = 'Unknown app';
export const DELETED_CONNECTION = 'Deleted connection';

export function outcomeOption(outcome: AuditOutcome): (typeof OUTCOMES)[number] {
    return OUTCOMES.find(option => option.value === outcome);
}

/** Who made a row's call, as the list names it. */
export function appName(entry: AuditLogEntry): string {
    if (!entry.tokenId) return MADE_ON_WEB;
    return entry.tokenName ?? UNKNOWN_APP;
}

/** `read_object` as "Read object"; the tool's own name stays in the row's details. */
export function actionLabel(action: string): string {
    const words = action.replace(/_/g, ' ').trim();
    return words ? words.charAt(0).toUpperCase() + words.slice(1) : action;
}

/** `activity-log_<first day>_<last day>.csv`: a custom range's own days, else UTC days ending today. */
export function exportFilename(filter: AuditLogFilter, query: AuditLogQuery, now: Date): string {
    if (filter.preset === 'custom' && parseDay(filter.customFrom) && parseDay(filter.customTo)) {
        return `activity-log_${filter.customFrom}_${filter.customTo}.csv`;
    }
    const day = (iso: string) => iso.slice(0, 10);
    return `activity-log_${day(query.from)}_${day(now.toISOString())}.csv`;
}

/** Reads a filter kept in storage; anything unreadable is the default. */
export function parseStoredFilter(stored: string | null): AuditLogFilter {
    if (!stored) return defaultFilter();
    try {
        const value = JSON.parse(stored) as Partial<AuditLogFilter>;
        const strings = (list: unknown) => Array.isArray(list) ? list.filter(item => typeof item === 'string') : [];
        return {
            preset: TIME_PRESETS.some(preset => preset.value === value.preset) ? value.preset : defaultFilter().preset,
            customFrom: typeof value.customFrom === 'string' ? value.customFrom : null,
            customTo: typeof value.customTo === 'string' ? value.customTo : null,
            outcomes: strings(value.outcomes).filter(outcome => OUTCOMES.some(option => option.value === outcome)) as AuditOutcome[],
            actions: strings(value.actions),
            tokenIds: strings(value.tokenIds),
            connectionIds: strings(value.connectionIds),
            bucket: typeof value.bucket === 'string' && value.bucket ? value.bucket : null,
            search: typeof value.search === 'string' ? value.search : '',
        };
    } catch {
        return defaultFilter();
    }
}
