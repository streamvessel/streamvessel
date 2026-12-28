import { buildServiceUrl, inferProviderFromEndpoint } from '@stream-vessel/s3-endpoint-kit';
import { CharsetClass, KeyFingerprint, RedactedConnection, SecretShape, SerializedError } from './connection-report';

export function classifyCharset(value: string): CharsetClass {
    const v = value.trim();
    if (/^[A-Z0-9]+$/.test(v)) return 'upper-alnum';
    if (/^[a-z0-9]+$/.test(v)) return 'lower-alnum';
    if (/^[A-Za-z0-9]+$/.test(v)) return 'mixed-alnum';
    if (/^[A-Za-z0-9+/=_-]+$/.test(v)) return 'base64ish';
    return 'other';
}

export function keyFingerprint(value: string): KeyFingerprint | null {
    if (!value) return null;
    return {
        prefix: value.slice(0, 4),
        length: value.length,
        charset: classifyCharset(value),
        hasWhitespace: /\s/.test(value),
    };
}

export function secretShape(value: string): SecretShape | null {
    if (!value) return null;
    return {
        length: value.length,
        charset: classifyCharset(value),
        hasWhitespace: /\s/.test(value),
        hasNewline: /\n|\r/.test(value),
        looksUrlEncoded: /%[0-9A-Fa-f]{2}/.test(value),
    };
}

export function maskRoleArn(arn: string): string | null {
    if (!arn) return null;
    return arn.replace(/::(\d{12})(?=:)/g, (_m, digits) => `::${'*'.repeat(digits.length)}`);
}

export interface ScrubValues {
    secretKey?: string;
    externalId?: string;
    accessKey?: string;
}

/** The fingerprint publishes `value.slice(0, 4)`, so anything shorter is already disclosed. */
const MIN_ACCESS_KEY_LENGTH = 8;

export function scrubText(text: string, values: ScrubValues): string {
    if (!text) return text;
    let out = text;

    // split/join, never RegExp: a secret containing + or ( would mismatch or throw.
    for (const value of [values.secretKey, values.externalId]) {
        if (value) out = out.split(value).join('[redacted]');
    }
    if (values.accessKey && values.accessKey.length >= MIN_ACCESS_KEY_LENGTH) {
        const fingerprint = `${values.accessKey.slice(0, 4)}…[${values.accessKey.length} chars]`;
        out = out.split(values.accessKey).join(fingerprint);
    }

    out = out.replace(/^x-amz-security-token:.*$/gim, 'x-amz-security-token:[redacted]');
    out = out.replace(/^authorization:.*$/gim, 'authorization:[redacted]');
    out = out.replace(/(\w+:\/\/)[^/@\s]+@/g, '$1[redacted]@');
    out = out.replace(/([?&](?:X-Amz-Signature|X-Amz-Credential|X-Amz-Security-Token)=)[^&\s"]*/gi, '$1[redacted]');

    return out;
}

// CanonicalRequestBytes / StringToSignBytes are hex-encoded copies of their siblings, so
// the line-anchored x-amz-security-token rule cannot reach the token inside them.
const DENY_KEY = /secret|password|token|credential|authorization|cookie|canonicalrequestbytes|stringtosignbytes/i;
const HEADER_ALLOW = new Set(['server', 'date', 'content-type', 'via', 'x-cache', 'cf-ray']);
const MAX_VALUE = 4096;
const MAX_MESSAGE = 1000;
const MAX_DEPTH = 6;
const MAX_ERROR_DEPTH = 4;

export type RedactionContext = Pick<RedactedConnection,
    'mode' | 'formValid' | 'invalidControls' | 'hostOrigins' | 'hostGranted' | 'endpointBucketDetection'>;

/**
 * buildServiceUrl throws on an explicit non-HTTP protocol (`url.ts:145`) — and
 * `https:://typo` is exactly the mistake this feature exists to capture. Throwing here
 * would take out the recorder on the very attempt worth recording.
 */
function safeBuildServiceUrl(endpoint: string, pathStyle: boolean): string {
    try {
        return buildServiceUrl(endpoint, '${bucket}', pathStyle);
    } catch {
        return '';
    }
}

export function redactConnection(form: any, ctx: RedactionContext): RedactedConnection {
    const scrub = (s: string) => scrubText(s ?? '', { secretKey: form.secretKey, externalId: form.externalId, accessKey: form.accessKey });
    const endpoint = form.serviceEndpoint ?? '';
    const roleArn = maskRoleArn(form.roleArn ?? '');
    // Both strings are lifted out of the endpoint, which is scrubbed — so a
    // credential-shaped path segment would ship here beside its own redaction.
    const detection = ctx.endpointBucketDetection;
    return {
        mode: ctx.mode,
        provider: form.provider ?? 'aws',
        inferredProvider: inferProviderFromEndpoint(endpoint),
        serviceEndpoint: scrub(endpoint),
        resolvedUrl: endpoint ? scrub(safeBuildServiceUrl(endpoint, form.pathStyle)) : '',
        secureTransfer: !!form.secureTransfer,
        pathStyle: !!form.pathStyle,
        region: scrub(form.region ?? ''),
        bucketPath: scrub(form.bucketPath ?? ''),
        bucketList: scrub(form.bucketList ?? ''),
        assumeRole: !!form.assumeRole,
        roleArn: roleArn === null ? null : scrub(roleArn),
        hasExternalId: !!form.externalId,
        stsEndpoint: scrub(form.stsEndpoint ?? ''),
        accessKey: keyFingerprint(form.accessKey ?? ''),
        secretKey: secretShape(form.secretKey ?? ''),
        formValid: ctx.formValid,
        invalidControls: ctx.invalidControls,
        // The kit's host parser has no userinfo handling, so a pasted
        // `https://KEY:SECRET@host` reaches this as the origin itself.
        hostOrigins: (ctx.hostOrigins ?? []).map(origin => scrub(origin)),
        hostGranted: ctx.hostGranted,
        endpointBucketDetection: detection ? {
            ...detection,
            correctedEndpoint: scrub(detection.correctedEndpoint),
            extractedBucket: scrub(detection.extractedBucket),
        } : null,
    };
}

export function serializeError(err: any, values: ScrubValues, seen: WeakSet<object> = new WeakSet(), causeDepth = 0): SerializedError {
    const scrub = (s: string) => scrubText(s, values);
    // The name is promoted to the top level and handed to GA4 as error_name.
    const errorName = (name: unknown) => scrub(String(name ?? 'Error')).slice(0, MAX_MESSAGE);

    // Object.keys on a primitive indexes it, which reconstructs a thrown string
    // character by character.
    if (err !== null && typeof err !== 'object') {
        return { name: typeof err, message: scrub(String(err)).slice(0, MAX_MESSAGE), fields: {} };
    }
    if (err && (causeDepth >= MAX_ERROR_DEPTH || seen.has(err))) {
        return { name: errorName(err.name), message: '[omitted]', fields: {} };
    }
    if (err) seen.add(err);

    const walk = (value: any, depth: number): unknown => {
        if (value === null || value === undefined) return value;
        if (typeof value === 'string') {
            const s = scrub(value);
            return s.length > MAX_VALUE ? `${s.slice(0, MAX_VALUE)}…[truncated]` : s;
        }
        if (typeof value !== 'object') return value;
        if (depth >= MAX_DEPTH || seen.has(value)) return '[omitted]';
        seen.add(value);
        if (Array.isArray(value)) return value.map(v => walk(v, depth + 1));
        const out: Record<string, unknown> = {};
        for (const key of Object.keys(value)) {
            if (DENY_KEY.test(key)) continue;
            out[key] = walk(value[key], depth + 1);
        }
        return out;
    };

    const headers = (raw: Record<string, string> | undefined) => {
        const out: Record<string, string> = {};
        for (const key of Object.keys(raw ?? {})) {
            const k = key.toLowerCase();
            if (DENY_KEY.test(k)) continue;
            if (HEADER_ALLOW.has(k) || k.startsWith('x-amz-')) out[k] = scrub(raw[key]);
        }
        return out;
    };

    // `probe` and `$response` are serialized explicitly below; excluding them here is
    // what stops the advisory HeadBucket error being emitted twice. `name` is excluded
    // for the same reason and is easy to miss: assigning err.name creates an OWN
    // ENUMERABLE property, so Object.keys picks it up and it lands in fields as well as
    // at the top level. `fields` is everything ELSE the error carried.
    const PROMOTED = new Set(['probe', '$response', 'name', 'message', 'phase', 'sdkOperation', 'cause']);
    const fields: Record<string, unknown> = {};
    for (const key of Object.keys(err ?? {})) {
        if (PROMOTED.has(key) || DENY_KEY.test(key)) continue;
        fields[key] = walk(err[key], 0);
    }
    for (const key of ['$metadata', '$fault', '$service', 'Code', 'Resource', 'Region', 'BucketRegion', 'RequestId', 'HostId', 'stack']) {
        if (err?.[key] !== undefined && fields[key] === undefined) fields[key] = walk(err[key], 0);
    }
    if (err?.$response) {
        fields['$response'] = { statusCode: err.$response.statusCode, headers: headers(err.$response.headers) };
    }

    const body = typeof err?.$response?.body === 'string' ? scrub(err.$response.body) : undefined;

    const out: SerializedError = {
        name: errorName(err?.name),
        message: scrub(String(err?.message ?? '')).slice(0, MAX_MESSAGE),
        fields,
    };
    if (err?.phase) out.phase = err.phase;
    if (err?.sdkOperation) out.sdkOperation = err.sdkOperation;
    if (body !== undefined) out.responseBody = body.length > MAX_VALUE ? `${body.slice(0, MAX_VALUE)}…[truncated]` : body;
    if (err?.cause) out.cause = serializeError(err.cause, values, seen, causeDepth + 1);
    if (err?.probe?.headBucket) out.probe = { headBucket: serializeError(err.probe.headBucket, values, seen, causeDepth + 1) };
    return out;
}
