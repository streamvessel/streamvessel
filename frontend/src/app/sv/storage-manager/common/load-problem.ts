import { HttpErrorResponse } from '@angular/common/http';
import {
    awsEndpointRegion, awsRegionalHost, getProviderTemplate, plainRegion, ProviderId, regionMismatchFromError,
} from '@stream-vessel/s3-endpoint-kit';
import { ToastMessageOptions } from 'primeng/api';
import { permissionMessage } from '../../../service/app-messages.service';
import { isConnectivityError } from './connectivity-error';
import { NO_ANSWER_CODES } from '../../../service/no-answer-codes';
import { isPreflightShaped } from '../service/multipart-errors';
import { answered, ErrorFacts, errorFacts, providerFailed, providerLabel, providerSaid } from './storage-error-facts';
import { ConnectionScope } from './connection-scope';
import { ROLE_REFUSED, RoleArnRule, roleArnRule, STS_ROLE_REFUSALS } from './assume-role';
import { BrowserReadBlocked, browserReadBlocked } from './cors-remedy/browser-read-blocked';
import { federatedErrorCode } from './federated-connection';
import { providerNameAtStart, providerNameOrDefault } from '../../../service/server-config/provider-name';

/** Why a listing failed, in the terms a person can act on. CORS has no cause of its own:
 *  the connectors that can tell it apart raise a `userFacing` error that says to press
 *  Apply CORS, and a bare status 0 cannot be told from a network loss. */
export type LoadCause =
    'network' | 'denied' | 'credentials' | 'role' | 'missing' | 'item-missing' | 'region' | 'refused' | 'busy' | 'provider-failed'
    | FederatedCause | 'other';

/**
 * A federated connection's own refusals: the provider sign-in expired, the
 * provider took the user's access away, the provider assigned the user no policy it still has, the
 * provider's own setup refused Stream Vessel's lookup, or the provider handed out no keys. None is fixed by editing the connection, which the provider manages.
 */
export type FederatedCause =
    'sign-in-required' | 'access-revoked' | 'policy-missing' | 'provider-setup' | 'keys-unavailable';

/** The words for each, naming the provider where the install gave its name. */
function federatedWording(cause: FederatedCause): Omit<LoadProblem, 'cause'> {
    const provider = providerNameOrDefault();
    switch (cause) {
        case 'sign-in-required': return {
            title: 'Sign in again',
            detail: `Your sign-in with ${provider} has expired. Sign in again to keep working with this storage.`,
            signInAgain: true,
        };
        case 'access-revoked': return { title: 'Your access was removed', detail: `Contact ${provider} to get it back.` };
        case 'policy-missing': return {
            title: 'No storage assigned to you yet',
            detail: `${providerNameAtStart()} has not given you access to any storage yet. Ask them to assign you a policy.`,
        };
        // Not the user's access: the provider refused Stream Vessel's own lookup of who the user is, or
        // the lookup's host is one this deployment does not allow.
        case 'provider-setup': return {
            title: `${providerNameAtStart()}'s setup is blocking access`,
            detail: `This is a setting on ${provider}'s side, not a problem with your access. Ask them to fix it.`,
        };
        case 'keys-unavailable': return {
            title: `${providerNameAtStart()} gave no keys for this connection`,
            detail: `Try again later, or contact ${provider} if it keeps happening.`,
        };
    }
}

export function isFederatedCause(cause: LoadCause): cause is FederatedCause {
    return cause === 'sign-in-required' || cause === 'access-revoked' || cause === 'policy-missing'
        || cause === 'provider-setup' || cause === 'keys-unavailable';
}

export interface LoadProblem {
    cause: LoadCause;
    /** What happened, as a heading. */
    title: string;
    /** What to do next. */
    detail: string;
    /** A read the browser refused (an archive, on web): the listing shows the CORS remedy instead. */
    blocked?: BrowserReadBlocked;
    /** The cause is in the connection's own settings (role, keys, region, address); see `editingFixes`. */
    inConnection?: boolean;
    /** Signing in through the storage provider again fixes it (`FederatedSignInRequired`): offer Sign in again. */
    signInAgain?: boolean;
}

const CREDENTIAL_CODES = new Set([
    'InvalidAccessKeyId', 'SignatureDoesNotMatch', 'InvalidClientTokenId', 'ExpiredToken',
    'TokenRefreshRequired', 'CredentialsProviderError',
]);
// WrongRegion is the server's name for a signing-region refusal it could not correct.
const REGION_CODES = new Set(['AuthorizationHeaderMalformed', 'WrongRegion']);
// STS refusing the connection's role. A device connection's SDK error can't be told apart, so it reads as `denied`.
const ROLE_CODES: ReadonlySet<string> = new Set([...STS_ROLE_REFUSALS, 'RoleArnRejected']);
// BucketForbidden and PrefixForbidden are the server's names for a scoped connection's refusal.
const DENIED_CODES = new Set([
    'AccessDenied', 'AccessDeniedException', 'Forbidden', 'AllAccessDisabled', 'BucketForbidden', 'PrefixForbidden',
]);

const WORDING: Record<Exclude<LoadCause, FederatedCause>, Omit<LoadProblem, 'cause'>> = {
    network: {
        title: 'Could not reach the storage',
        detail: 'Check your internet connection, that the storage address is right, and that the storage service is up.',
    },
    denied: {
        title: 'You don\'t have access here',
        detail: 'Ask the bucket\'s owner for access, or check what this connection\'s keys are allowed to do.',
    },
    role: {
        title: 'The connection\'s role could not be assumed',
        detail: 'Edit the connection and check its role settings, and that the storage lets the connection\'s keys assume the role.',
    },
    credentials: {
        title: 'The connection\'s credentials were not accepted',
        detail: 'Edit the connection and check its access key and secret key, or renew its session token if it uses one.',
    },
    region: {
        title: 'The storage expects another signing region',
        detail: 'Edit the connection and check its region, or leave it empty so it is found automatically.',
    },
    missing: {
        title: 'Bucket not found',
        detail: "There's no bucket with this name on this connection. It may have been deleted or renamed, or the name may be wrong.",
    },
    'item-missing': {
        title: 'Not found',
        detail: 'It may have been deleted, moved or renamed. Refresh the folder to see what is there now.',
    },
    refused: {
        title: 'The storage refused this request',
        detail: 'The storage did not say why.',
    },
    busy: {
        title: 'The storage is busy',
        detail: 'It asked to slow down. Wait a moment and try again.',
    },
    'provider-failed': {
        title: 'The storage had a problem',
        detail: 'Try again in a moment.',
    },
    other: {
        title: 'Could not load this folder',
        detail: 'Something went wrong on the storage side. Try again in a moment.',
    },
};

/** Causes whose fix is a field of the connection: its role, its keys, its region. */
const FIXED_IN_CONNECTION: ReadonlySet<LoadCause> = new Set(['role', 'credentials', 'region']);

/**
 * Whether the cause is in the connection's settings. Not the server's own 401 (this app's sign-in); of
 * the no-answer codes, only an address that did not resolve or an STS endpoint the user set.
 */
function inConnection(error: any, cause: LoadCause, facts: ErrorFacts): boolean {
    if (error instanceof HttpErrorResponse && error.status === 401) {
        return false;
    }
    return FIXED_IN_CONNECTION.has(cause)
        || (cause === 'network' && (facts.code === 'UnknownHost' || facts.field === 'stsEndpoint'));
}

/** Whether editing the connection can fix `problem`, for someone who may edit it. */
export function editingFixes(
    problem: LoadProblem | null | undefined,
    scope: Partial<Pick<ConnectionScope, 'editableScope' | 'editableConnection'>> | null | undefined,
): boolean {
    if (!problem) {
        return false;
    }
    if (problem.cause === 'missing') {
        return !!scope?.editableScope;
    }
    return !!problem.inConnection && !!scope?.editableConnection;
}

/** The cause, and for a region refusal the region it asks for. */
function causeOf(error: any, facts: ErrorFacts): { cause: LoadCause; expected?: string } {
    // Ahead of the 403 rule: a revoked access, a missing policy or a refused lookup is a 403 that no key or grant here fixes.
    const federated = federatedCauseOf(error);
    if (federated) {
        return { cause: federated };
    }
    const { code, responseStatus, status } = facts;
    // Ahead of the 401 rule: RunPod refuses a wrong region with a 401 AccessDenied.
    const expected = expectedRegionOf(error);
    if (REGION_CODES.has(code) || expected) {
        return { cause: 'region', expected };
    }
    // Ahead of the 403 rule: the server answers a denied AssumeRole with a 403 on `roleArn`.
    if (ROLE_CODES.has(code) || facts.field === 'roleArn') {
        return { cause: 'role' };
    }
    // the server relays a provider's 401 as a 422, so the provider's own status counts too.
    if (CREDENTIAL_CODES.has(code) || responseStatus === 401 || status === 401) {
        return { cause: 'credentials' };
    }
    if (DENIED_CODES.has(code) || responseStatus === 403) {
        return { cause: 'denied' };
    }
    if (code === 'NoSuchBucket') {
        return { cause: 'missing' };
    }
    if (code === 'NoSuchKey' || (answered(facts) && status === 404 && (!code || code === 'NotFound'))) {
        return { cause: 'item-missing' };
    }
    if (responseStatus === 429 || code === 'SlowDown') {
        return { cause: 'busy' };
    }
    if (answered(facts) && status >= 500) {
        return { cause: 'provider-failed' };
    }
    if (answered(facts) && status >= 400) {
        return { cause: 'refused' };
    }
    return { cause: NO_ANSWER_CODES.has(code) || isConnectivityError(error) || isPreflightShaped(error) ? 'network' : 'other' };
}

function federatedCauseOf(error: any): FederatedCause | null {
    switch (federatedErrorCode(error)) {
        case 'FederatedSignInRequired': return 'sign-in-required';
        case 'FederatedAccessRevoked': return 'access-revoked';
        case 'ProviderPolicyMissing': return 'policy-missing';
        case 'ProviderLookupRefused':
        case 'ProviderLookupEndpointNotAllowed': return 'provider-setup';
        case 'FederatedKeysUnavailable': return 'keys-unavailable';
        default: return null;
    }
}

/**
 * A failed listing in plain words: what happened and what to do. Never the raw error text:
 * an SDK or HttpClient message carries the request URL, and that carries the customer's
 * folder names; only the provider's own message is quoted. An error already written for the
 * reader (a host grant, a `userFacing` connector error) keeps its own sentence as the next step.
 */
export function describeLoadError(
    error: any, scope?: Partial<Pick<ConnectionScope, 'rootId' | 'provider' | 'editableConnection'>>,
): LoadProblem {
    const facts = errorFacts(error);
    const { cause, expected } = causeOf(error, facts);
    if (isFederatedCause(cause)) {
        return { cause, ...federatedWording(cause) };
    }
    const speaker = providerLabel(scope?.provider);
    const detail = expected ? regionAdvice(expected) : specificDetail(cause, facts, scope, speaker) ?? WORDING[cause].detail;
    const title = titleFor(cause, facts, scope?.provider, speaker);
    const blocked = browserReadBlocked(error);
    return {
        cause, title, detail: permissionMessage(error) ?? detail,
        ...(blocked ? { blocked } : {}),
        ...(inConnection(error, cause, facts) ? { inConnection: true } : {}),
    };
}

/** The server names `stsEndpoint` only when the user set one and STS never answered there. */
function stsUnreachable(cause: LoadCause, facts: ErrorFacts): boolean {
    return cause === 'network' && facts.field === 'stsEndpoint';
}

function titleFor(cause: Exclude<LoadCause, FederatedCause>, facts: ErrorFacts, provider: ProviderId | undefined, speaker: string | null): string {
    if (cause === 'refused' && speaker) {
        return `${speaker} refused this request`;
    }
    if (stsUnreachable(cause, facts)) {
        return 'Could not reach the connection\'s STS endpoint';
    }
    if (cause === 'role') {
        const rule = roleRuleOf(provider);
        return (rule && ROLE_REFUSED[rule].explorerTitle) || WORDING.role.title;
    }
    return WORDING[cause].title;
}

/** Null for "Other…" or no provider: without the endpoint the rule is unknown. */
function roleRuleOf(provider: ProviderId | undefined): RoleArnRule | null {
    return !provider || provider === 'other' ? null : roleArnRule(getProviderTemplate(provider), false);
}

function specificDetail(
    cause: Exclude<LoadCause, FederatedCause>, facts: ErrorFacts,
    scope: Partial<Pick<ConnectionScope, 'rootId' | 'provider' | 'editableConnection'>> | undefined,
    speaker: string | null,
): string | null {
    // A recipient can't edit the connection, and STS's words name the owner's account.
    const recipient = scope?.editableConnection !== true;
    if (stsUnreachable(cause, facts)) {
        return recipient
            ? 'The connection\'s STS endpoint did not answer. Try again, or ask the connection\'s owner to check it.'
            : 'Edit the connection and check its STS endpoint address, and that the service there is up.';
    }
    if (cause === 'role') {
        if (recipient) {
            return 'Ask the connection\'s owner to check its role.';
        }
        // STS's own words often name the principal or policy at fault.
        const rule = roleRuleOf(scope?.provider);
        const check = (rule && ROLE_REFUSED[rule].explorer) || WORDING.role.detail;
        return facts.message ? `${check} ${providerSaid({ ...facts, code: null }, 'STS')}.` : check;
    }
    const bucket = scope?.rootId;
    if (cause === 'missing' && bucket) {
        return `There's no bucket named “${bucket}” on this connection. It may have been deleted or renamed, or the name may be wrong.`;
    }
    if (cause === 'refused') {
        return `${providerSaid(facts, speaker ?? 'The storage')}.`;
    }
    if (cause === 'provider-failed') {
        return providerFailed(facts, speaker ?? 'It');
    }
    return null;
}

/** What a region refusal's advice can be tailored to (the connection form has it); without it, every fix is named. */
export interface RegionContext {
    serviceEndpoint?: string;
    /** The region the user typed on a device connection, if any. */
    region?: string;
}

/**
 * The region a refusal asks for: the server's 422 `regionMismatch`, or a device connection's SDK
 * error read the way the server reads it. Only a plain region name, so nothing else is ever shown.
 */
export function expectedRegionOf(error: any): string | undefined {
    if (error instanceof HttpErrorResponse) {
        return plainRegion(error.error?.regionMismatch?.expectedRegion);
    }
    return regionMismatchFromError(error)?.expectedRegion;
}

/**
 * What to do about a refusal that asks for `expected`: an AWS endpoint names its region, so the
 * fix is the endpoint; a region the user typed is the fix; otherwise the region is found by
 * itself once nothing pins it.
 */
export function regionAdvice(expected: string, connection?: RegionContext): string {
    const asks = `The storage asks for requests signed for region ${expected}.`;
    const awsHost = awsRegionalHost(expected);
    if (connection?.serviceEndpoint && awsEndpointRegion(connection.serviceEndpoint)) {
        return `${asks} Edit the connection and change its endpoint to ${awsHost}.`;
    }
    if (connection?.region) {
        return `${asks} Edit the connection and set its Region to ${expected}, or clear it so the region is found automatically.`;
    }
    if (connection) {
        return `${asks} Edit the connection and set its Region to ${expected}.`;
    }
    return `${asks} Edit the connection: on an AWS endpoint use ${awsHost}; `
        + `otherwise set its Region to ${expected}, or clear it so the region is found automatically.`;
}

/** Whether asking again can help: a refusal, rejected keys or a missing bucket answer the same next time. */
export function retryable(problem: LoadProblem): boolean {
    return ['network', 'other', 'busy', 'provider-failed'].includes(problem.cause);
}

/**
 * The toast for a load failure that has nowhere inline to show. Every such toast goes
 * through here, so they all read alike: what happened, then what to do.
 */
export function loadProblemToast(problem: LoadProblem, summary = problem.title): ToastMessageOptions {
    return { severity: 'error', summary, detail: problem.detail };
}
