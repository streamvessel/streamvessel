import { ProviderId } from './providers';

export type CredentialField = 'accessKey' | 'secretKey';

/**
 * - `secret-in-access-field`: the access key field holds what looks like a secret.
 * - `api-token`: a provider's management API token, which cannot sign S3 requests; `token` says whose.
 * - `other-provider`: the access key has `suggestedProvider`'s distinctive shape.
 * - `unexpected-shape`: the key does not look like the selected provider's.
 */
export type CredentialAdviceKind = 'secret-in-access-field' | 'api-token' | 'other-provider' | 'unexpected-shape';

/** A warning about what was typed, as facts for the app to word. It never blocks a test or a save: formats change. */
export interface CredentialAdvice {
    field: CredentialField;
    kind: CredentialAdviceKind;
    suggestedProvider?: ProviderId;
    token?: ApiTokenOwner;
}

export type ApiTokenOwner = 'cloudflare' | 'digitalocean';

const AWS_ACCESS_KEY = /^(AKIA|ASIA)[A-Z0-9]{16}$/;
const R2_ACCESS_KEY = /^[0-9a-f]{32}$/i;
const HEX_64 = /^[0-9a-f]{64}$/i;

interface KeyShape {
    accessKey?: RegExp;
    secretKey?: RegExp;
}

/** Only providers whose formats are documented or consistently observed; the rest accept anything. */
const KEY_SHAPES: Partial<Record<ProviderId, KeyShape>> = {
    aws: { accessKey: AWS_ACCESS_KEY, secretKey: /^[A-Za-z0-9+/]{40}$/ },
    r2: { accessKey: R2_ACCESS_KEY, secretKey: HEX_64 },
    b2: { accessKey: /^([0-9a-f]{12}|00[0-9a-z]{23})$/, secretKey: /^K\d{3}[A-Za-z0-9+/]{27}$/ },
    do_spaces: { accessKey: /^DO[0-9A-Z]{18}$/ },
};

/** Access keys that name their provider by shape alone. */
const DISTINCTIVE_ACCESS_KEYS: readonly [ProviderId, RegExp][] = [
    ['aws', AWS_ACCESS_KEY],
    ['do_spaces', /^DO00[0-9A-Z]{16}$/],
    ['b2', /^00[0-9a-z]{23}$/],
    ['r2', R2_ACCESS_KEY],
];

interface ApiToken {
    pattern: RegExp;
    owner: ApiTokenOwner;
    /** Recognised only with this provider selected: the shape is too plain to tell on its own. */
    onlyFor?: ProviderId;
}

const API_TOKENS: readonly ApiToken[] = [
    { pattern: /^(cfut|cfat|cfk|cfoat)_/, owner: 'cloudflare' },
    { pattern: /^[A-Za-z0-9_-]{40}$/, owner: 'cloudflare', onlyFor: 'r2' },
    { pattern: /^do[opr]_v1_/, owner: 'digitalocean' },
];

/** Advice about the typed keys for `provider`, at most one per field. */
export function checkCredentials(provider: ProviderId, accessKey?: string | null, secretKey?: string | null): CredentialAdvice[] {
    const access = accessKey?.trim() ?? '';
    const secret = secretKey?.trim() ?? '';
    return [
        access ? adviseAccessKey(provider, access) : null,
        secret ? adviseSecretKey(provider, secret) : null,
    ].filter((advice): advice is CredentialAdvice => advice !== null);
}

function adviseAccessKey(provider: ProviderId, value: string): CredentialAdvice | null {
    const token = apiToken(provider, value);
    if (token) {
        return { field: 'accessKey', kind: 'api-token', token };
    }
    const shape = KEY_SHAPES[provider];
    if (shape?.accessKey?.test(value)) {
        return null;
    }
    if (HEX_64.test(value)) {
        return { field: 'accessKey', kind: 'secret-in-access-field' };
    }
    const owner = DISTINCTIVE_ACCESS_KEYS.find(([id, pattern]) => id !== provider && pattern.test(value))?.[0];
    if (owner && shape) {
        return { field: 'accessKey', kind: 'other-provider', suggestedProvider: owner };
    }
    return shape?.accessKey ? { field: 'accessKey', kind: 'unexpected-shape' } : null;
}

function adviseSecretKey(provider: ProviderId, value: string): CredentialAdvice | null {
    const token = apiToken(provider, value);
    if (token) {
        return { field: 'secretKey', kind: 'api-token', token };
    }
    const shape = KEY_SHAPES[provider];
    return !shape?.secretKey || shape.secretKey.test(value) ? null : { field: 'secretKey', kind: 'unexpected-shape' };
}

function apiToken(provider: ProviderId, value: string): ApiTokenOwner | null {
    return API_TOKENS.find(token => (!token.onlyFor || token.onlyFor === provider) && token.pattern.test(value))?.owner
        ?? null;
}

/** What a provider answered: its error code, HTTP status and own message, any of which may be missing. */
export interface ProviderErrorFacts {
    code?: string | null;
    status?: number | null;
    message?: string | null;
}

/** The field to blame and the code to explain it with, in place of the provider's own. */
export interface ProviderErrorExplanation {
    field: CredentialField;
    code: string;
}

interface ErrorRule {
    /** Unset: the provider's wording is distinctive enough to match whichever provider is selected. */
    providers?: readonly ProviderId[];
    code?: string;
    status?: number;
    message?: RegExp;
    explain: ProviderErrorExplanation;
}

const MALFORMED_ACCESS_KEY: ProviderErrorExplanation = { field: 'accessKey', code: 'MalformedAccessKey' };
const ACCESS_KEY_REJECTED: ProviderErrorExplanation = { field: 'accessKey', code: 'InvalidAccessKeyId' };

const ERROR_RULES: readonly ErrorRule[] = [
    // R2: "Credential access key has length 64, should be 32"
    { code: 'InvalidArgument', message: /access key has length/i, explain: MALFORMED_ACCESS_KEY },
    { message: /malformed access key id/i, explain: MALFORMED_ACCESS_KEY },
    { providers: ['r2'], code: 'Unauthorized', explain: ACCESS_KEY_REJECTED },
    { providers: ['r2'], status: 401, explain: ACCESS_KEY_REJECTED },
];

/** A provider's error, matched to the field it is about; null when nothing more is known than it said. */
export function explainProviderError(provider: ProviderId, facts: ProviderErrorFacts): ProviderErrorExplanation | null {
    return ERROR_RULES.find(rule =>
        (!rule.providers || rule.providers.includes(provider))
        && (!rule.code || rule.code === facts.code)
        && (!rule.status || rule.status === facts.status)
        && (!rule.message || rule.message.test(facts.message ?? '')),
    )?.explain ?? null;
}
