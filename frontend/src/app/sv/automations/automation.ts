/**
 * Types for the server's automations API, written from `backend/docs/openapi/webhooks.json`.
 * The API calls them "webhooks"; the UI calls them "automations". Times are ISO-8601 UTC strings,
 * and missing values are `null`. Keep in sync with the backend by hand.
 */

export type AutomationStatus = 'active' | 'paused' | 'pending_approval' | 'failing' | 'too_large' | 'disabled';
export type AutomationInterval = '1m' | '5m' | '15m' | '1h' | '1d';
export type AutomationKind = 'managed' | 'custom';
export type AutomationFilter = 'all' | 'attention' | 'inactive';

export interface Actor {
    type: 'web' | 'token' | 'oauth';
    /** The token's or OAuth client's name; null for the web app. */
    name: string | null;
    tokenId: string | null;
}

export interface ManagedRef {
    workflowId: string;
    workflowName?: string | null;
    editorUrl?: string | null;
}

export interface Automation {
    id: string;
    name: string;
    kind: AutomationKind;
    status: AutomationStatus;
    connectionId: string;
    connectionName: string | null;
    bucket: string;
    /** Normalized: empty for the whole bucket, else ending in '/'. */
    prefix: string;
    recursive: boolean;
    glob: string | null;
    interval: AutomationInterval;
    targetUrl: string;
    targetHost: string;
    /** 0 sends no download link; otherwise 5 to 60. */
    linkMinutes: number;
    signatureEnabled: boolean;
    headerName: string | null;
    previousSecretValidUntil: string | null;
    createdAt: string;
    createdBy: Actor | null;
    managedRef: ManagedRef | null;
    lastCheckedAt: string | null;
    nextCheckAt: string | null;
    lastSentAt: string | null;
    lastStatusCode: number | null;
    failingSince: string | null;
    missedEvents: number | null;
}

export interface AutomationCounts { all: number; attention: number; inactive: number }

export interface AutomationPage {
    items: Automation[];
    counts: AutomationCounts;
    page: number;
    size: number;
    total: number;
}

export interface HeaderRequest { name: string; value: string }

/** Fields sent by both create and update. */
export interface AutomationForm {
    name: string;
    connectionId: string;
    bucket: string;
    prefix: string;
    recursive: boolean;
    glob: string | null;
    interval: AutomationInterval;
    targetUrl: string;
    linkMinutes: number;
    signatureEnabled: boolean;
}

export interface CreateAutomationRequest extends AutomationForm {
    /** Create only: the user's own secret, else the server generates one. */
    secret?: string;
    /** Create only; edit sets the header with its own calls. */
    header?: HeaderRequest;
}

export interface CreatedAutomation {
    automation: Automation;
    /** The generated secret, or null if the user supplied one or turned signing off. */
    secret: string | null;
    approvalUrl: string | null;
}

export interface TestResult {
    delivered: boolean;
    statusCode: number | null;
    durationMs: number | null;
    key: string | null;
    reason: string | null;
    deliveryId: string | null;
}

export interface Delivery {
    id: string;
    eventId: string;
    key: string | null;
    size: number | null;
    test: boolean;
    status: 'pending' | 'delivered' | 'dead';
    attempt: number;
    maxAttempts: number;
    statusCode: number | null;
    durationMs: number | null;
    reason: string | null;
    createdAt: string;
    lastAttemptAt: string | null;
    nextAttemptAt: string | null;
}

export type ActivityAction = 'created' | 'updated' | 'paused' | 'resumed' | 'disabled' | 'address_approved' | 'too_large' | 'checks_failed' | 'access_lost'
    | 'secret_revealed' | 'secret_rotated' | 'secret_set' | 'header_revealed' | 'header_set' | 'header_cleared';

export interface ActivityEntry { action: ActivityAction; actor: Actor | null; at: string }

export interface SecretResponse { secret: string; previousSecretValidUntil: string | null }

export interface ApprovedAddress {
    id: string;
    host: string;
    approvedAt: string;
    automations: number;
    inactiveAutomations: number;
}

export interface ApprovedAddressResult { address: ApprovedAddress; automationsStarted: number }

/** Error codes the server returns. Branch on these, never on the message text. */
export type AutomationErrorCode = 'ValidationFailed' | 'TargetUrlInvalid' | 'PrivateAddress' | 'HeaderNotAllowed'
    | 'ConfirmationMismatch' | 'ManagedNeedsToken' | 'ReceiverAuthRequired' | 'AutomationsNotAllowed'
    | 'WebSessionRequired' | 'AutomationManaged' | 'AddressNotApproved' | 'FolderTooLarge' | 'AutomationLimit'
    | 'SignatureDisabled' | 'NoHeader' | 'TestNotAvailable' | 'SecretKeyUnreadable';

export const INTERVAL_OPTIONS: { label: string; value: AutomationInterval }[] = [
    { label: '1 min', value: '1m' },
    { label: '5 min', value: '5m' },
    { label: '15 min', value: '15m' },
    { label: '1 hour', value: '1h' },
    { label: 'Daily', value: '1d' },
];

const INTERVAL_TEXT: Record<AutomationInterval, string> = {
    '1m': 'Every 1 min', '5m': 'Every 5 min', '15m': 'Every 15 min', '1h': 'Every hour', '1d': 'Daily',
};

export function intervalText(interval: AutomationInterval): string {
    return INTERVAL_TEXT[interval] ?? interval;
}

export const LINK_OPTIONS: { label: string; value: number }[] = [
    { label: 'Works for 60 minutes', value: 60 },
    { label: 'Works for 30 minutes', value: 30 },
    { label: 'Works for 15 minutes', value: 15 },
    { label: 'Works for 5 minutes', value: 5 },
    { label: 'Off', value: 0 },
];

/** Same rule as the server: `whsec_` plus base64 of 24–64 bytes. */
export const SECRET_PATTERN = /^whsec_(?:(?:[A-Za-z0-9+/]{4}){8,21}|(?:[A-Za-z0-9+/]{4}){8,20}[A-Za-z0-9+/]{3}=|(?:[A-Za-z0-9+/]{4}){8,21}[A-Za-z0-9+/]{2}==)$/;
/** Same rule as the server: a valid HTTP header name. */
export const HEADER_NAME_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
/** Same rule as the server: printable ASCII, space and tab. */
export const HEADER_VALUE_PATTERN = /^[\t\x20-\x7E]+$/;

export function errorCodeOf(error: any): AutomationErrorCode | null {
    return error?.error?.errorCode ?? error?.error?.fieldErrors?.[0]?.errorCode ?? null;
}
