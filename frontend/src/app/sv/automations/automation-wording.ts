import { plural } from '../storage-manager/common/plural';
import { TagSeverity } from '../storage-manager/common/access-level';
import { ActivityAction, Actor, Automation, AutomationStatus } from './automation';

const STATUS: Record<AutomationStatus, { label: string; severity: TagSeverity }> = {
    active: { label: 'Active', severity: 'success' },
    failing: { label: "Can't reach your app", severity: 'danger' },
    pending_approval: { label: 'Needs your approval', severity: 'warn' },
    too_large: { label: 'Folder too large', severity: 'warn' },
    paused: { label: 'Paused', severity: 'secondary' },
    disabled: { label: 'Turned off', severity: 'secondary' },
};

export function statusLabel(status: AutomationStatus): string {
    return STATUS[status]?.label ?? status;
}

export function statusSeverity(status: AutomationStatus): TagSeverity {
    return STATUS[status]?.severity ?? 'secondary';
}

/** Short reason shown under a status. */
export function statusDetail(a: Automation, now = Date.now()): string {
    switch (a.status) {
        case 'pending_approval': return 'Address not approved';
        case 'too_large': return 'Over 10,000 files, so checks stopped';
        case 'failing': {
            const code = a.lastStatusCode ? `Error ${a.lastStatusCode}` : 'No answer';
            return a.failingSince ? `${code} for ${duration(now - Date.parse(a.failingSince))}` : code;
        }
        case 'disabled':
            return a.missedEvents ? `${plural(a.missedEvents, 'new file')} weren't sent.` : '';
        default: return '';
    }
}

/** Sort order for status: needs-attention first, as the server sorts. */
const STATUS_RANK: Record<AutomationStatus, number> = {
    pending_approval: 0, failing: 1, too_large: 2, disabled: 3, paused: 4, active: 5,
};

export function statusRank(status: AutomationStatus): number {
    return STATUS_RANK[status] ?? 9;
}

/** Checked and sending: active, or active with failing deliveries. */
export function isRunning(status: AutomationStatus): boolean {
    return status === 'active' || status === 'failing';
}

/** The "Needs attention" filter, as the server counts it. */
export function needsAttention(status: AutomationStatus): boolean {
    return status === 'pending_approval' || status === 'failing' || status === 'too_large';
}

/** The "Paused or off" filter, as the server counts it. */
export function inactive(status: AutomationStatus): boolean {
    return status === 'paused' || status === 'disabled';
}

/** Who set it up: the badge and the "Set up by …" line. */
export interface Origin { badge: string; line: string; style: 'n8n' | 'agent' | 'you' }

export function originOf(a: Automation): Origin {
    if (a.kind === 'managed') return { badge: 'n8n', line: 'Set up in n8n, edit it there', style: 'n8n' };
    const actor = a.createdBy;
    if (!actor || actor.type === 'web') return { badge: 'You', line: 'Set up by you', style: 'you' };
    const name = actor.name || 'an app';
    return { badge: actor.name || 'App', line: `Set up by ${name}`, style: 'agent' };
}

/** "You, in the web app" or "Claude, through MCP"; null means the server. */
export function actorText(actor: Actor | null): string {
    if (!actor) return 'StreamVessel';
    if (actor.type === 'web') return 'You, in the web app';
    return `${actor.name || 'An app'}, through MCP`;
}

export function folderText(a: Pick<Automation, 'bucket' | 'prefix'>): string {
    return `${a.bucket}/${a.prefix ?? ''}`;
}

/** "Just now", "2 min ago", "4 days ago". */
export function ago(iso: string | null | undefined, now = Date.now()): string | null {
    if (!iso) return null;
    const ms = now - Date.parse(iso);
    if (ms < 60_000) return 'Just now';
    return `${duration(ms)} ago`;
}

/** "In 12 seconds", "In 4 min". */
export function inTime(iso: string | null | undefined, now = Date.now()): string | null {
    if (!iso) return null;
    const ms = Date.parse(iso) - now;
    if (ms <= 0) return 'Any moment';
    if (ms < 60_000) return `In ${Math.max(1, Math.round(ms / 1000))} seconds`;
    return `In ${duration(ms)}`;
}

/** "2 min", "3 hours", "4 days". */
export function duration(ms: number): string {
    const minutes = Math.max(1, Math.floor(ms / 60_000));
    if (minutes < 60) return `${minutes} min`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return plural(hours, 'hour');
    return plural(Math.floor(hours / 24), 'day');
}

/** Text for the "Your app answered" column. */
export function answerText(statusCode: number | null, durationMs: number | null, reason: string | null): string {
    const took = durationMs != null ? `, after ${(durationMs / 1000).toFixed(1)} s` : '';
    if (statusCode == null) return `${reason || 'No answer'}${took}`;
    const text = statusCode >= 200 && statusCode < 300 ? 'OK' : (reason || HTTP_REASON[statusCode] || 'Error');
    return `${text}${took}`;
}

const HTTP_REASON: Record<number, string> = {
    400: 'Bad request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not found', 408: 'Timed out',
    409: 'Conflict', 410: 'Gone', 413: 'Too large', 429: 'Too many requests', 500: 'Server error',
    502: 'Bad gateway', 503: 'Unavailable', 504: 'Gateway timeout',
};

const ACTIVITY: Record<ActivityAction, string> = {
    created: 'Automation created',
    updated: 'Settings changed',
    paused: 'Paused',
    resumed: 'Turned on',
    disabled: 'Turned off',
    address_approved: 'Address approved',
    secret_revealed: 'Signing secret shown',
    secret_rotated: 'Signing secret rotated',
    secret_set: 'Signing secret replaced',
    header_revealed: 'Extra header shown',
    header_set: 'Extra header changed',
    header_cleared: 'Extra header removed',
    too_large: 'Stopped: folder over 10,000 files',
    checks_failed: 'Turned off: checks failed for 3 days',
    access_lost: 'Turned off: lost access to the folder',
};

export function activityText(action: ActivityAction): string {
    return ACTIVITY[action] ?? action;
}
