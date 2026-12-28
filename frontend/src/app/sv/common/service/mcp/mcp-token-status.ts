import { McpToken } from '../dto/McpToken';

export type McpTokenStatus = 'ACTIVE' | 'EXPIRED' | 'REVOKED';
/** No 'never': the server gives an omitted expiry 90 days and refuses one past a year. */
export type ExpiryPreset = '30d' | '90d' | '1y' | 'custom';

const DAY_MS = 86_400_000;
/** The server's MAX_LIFETIME. Days, not a calendar year: a year spanning 29 February is 366 days, and
 *  with this clock a few seconds ahead of the server's that is past its day of slack. */
export const MAX_LIFETIME_DAYS = 365;
const EXPIRING_SOON_DAYS = 14;

export function tokenStatus(token: McpToken, now: number = Date.now()): McpTokenStatus {
    if (token.revokedAt) return 'REVOKED';
    if (token.expiresAt && Date.parse(token.expiresAt) <= now) return 'EXPIRED';
    return 'ACTIVE';
}

export function daysUntilExpiry(token: McpToken, now: number = Date.now()): number | null {
    if (!token.expiresAt) return null;
    return Math.ceil((Date.parse(token.expiresAt) - now) / DAY_MS);
}

/** The tag an expiring-soon row shows: "in 1 day", "in 3 days". */
export function expiresInLabel(token: McpToken, now: number = Date.now()): string {
    const days = daysUntilExpiry(token, now);
    return `in ${days} ${days === 1 ? 'day' : 'days'}`;
}

export function isExpiringSoon(token: McpToken, now: number = Date.now()): boolean {
    if (tokenStatus(token, now) !== 'ACTIVE') return false;
    const days = daysUntilExpiry(token, now);
    return days !== null && days <= EXPIRING_SOON_DAYS;
}

function addDays(now: Date, days: number): Date {
    const date = new Date(now.getTime());
    date.setDate(date.getDate() + days);
    return date;
}

export const PRESET_DAYS: Record<Exclude<ExpiryPreset, 'custom'>, number> = { '30d': 30, '90d': 90, '1y': MAX_LIFETIME_DAYS };

/** The choices both the token dialog and the OAuth consent page offer, in that order. */
export const EXPIRY_PRESET_OPTIONS: { label: string; value: ExpiryPreset }[] = [
    { label: '30 days', value: '30d' },
    { label: '90 days', value: '90d' },
    { label: '1 year', value: '1y' },
    { label: 'Custom…', value: 'custom' }
];

export type CustomExpiryError = { required: true } | { past: true } | { tooFar: true };

/** Presets only. `custom` is supplied by the calendar and converted by the caller. */
export function expiryFromPreset(preset: Exclude<ExpiryPreset, 'custom'>, now: Date = new Date()): string {
    return addDays(now, PRESET_DAYS[preset]).toISOString();
}

/**
 * Why a custom expiry would be refused, or null. A minute of slack: the calendar offers tomorrow,
 * which is minutes away at 23:58 and past by the time a slowly filled form reaches the server. Past the
 * year the server refuses a mint outright, so it is caught here rather than shown as a server fault.
 */
export function customExpiryError(custom: Date | null, now: Date = new Date()): CustomExpiryError | null {
    if (!custom) return { required: true };
    if (custom.getTime() <= now.getTime() + 60_000) return { past: true };
    if (custom.getTime() > maxExpiryDate(now).getTime()) return { tooFar: true };
    return null;
}

/** The latest date the server accepts. Beyond it the mint is refused, not shortened. */
export function maxExpiryDate(now: Date = new Date()): Date {
    return addDays(now, MAX_LIFETIME_DAYS);
}

/** Where Custom starts: a month ahead, at the end of that day. */
export function customExpiryDefault(now: Date = new Date()): Date {
    const date = addDays(now, 30);
    date.setHours(23, 59, 0, 0);
    return date;
}

/** Tomorrow. Today's local midnight is always in the past, so @Future would reject it. */
export function minExpiryDate(now: Date = new Date()): Date {
    return addDays(now, 1);
}
