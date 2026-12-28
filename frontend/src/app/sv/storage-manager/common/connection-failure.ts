import { FormGroup } from '@angular/forms';
import { explainProviderError, ProviderId } from '@stream-vessel/s3-endpoint-kit';
import { errorTranslations, stsEndpointTranslations } from '../../common/components/validation-error/error-translations';
import { applyFieldErrors } from '../../common/forms/field-errors';
import { FieldError } from '../../common/service/dto/FieldError';
import { answered, ErrorFacts, providerFailed, providerLabel, providerSaid } from './storage-error-facts';
import { ROLE_REFUSED, RoleArnRule, STS_ROLE_REFUSALS } from './assume-role';

const CODE_ALIASES: Record<string, string> = { InvalidClientTokenId: 'InvalidAccessKeyId' };

/** Only causes that belong to one field; a storage that never answered names none (the AWS form has no endpoint to mark). */
const CODE_FIELDS: Record<string, string> = {
    InvalidAccessKeyId: 'accessKey',
    MalformedAccessKey: 'accessKey',
    SignatureDoesNotMatch: 'secretKey',
    AuthorizationHeaderMalformed: 'region',
    HostNameError: 'serviceEndpoint',
    UnknownHost: 'serviceEndpoint',
    NoSuchBucket: 'bucketPath',
};

/** How the banner names a field whose own message already says what is wrong. */
const FIELD_NAMES: Record<string, string> = {
    accessKey: 'access key',
    secretKey: 'secret key',
    serviceEndpoint: 'service endpoint',
    region: 'region',
    bucketPath: 'bucket / path',
    roleArn: 'role ARN',
};

/** Refusals whose sentence says more than their field does; the bucket-path hint follows them. */
const BANNER_KEEPS_TEXT = new Set(['ListBucketsDenied', 'AccessDenied']);

export interface TestFailure {
    text: string | null;
    fieldError: FieldError | null;
    /** The text says more than the field's message, so the banner keeps it. */
    keepText?: boolean;
}

/**
 * A failed connection test in words, and the field to mark: a known cause if there is one, else what
 * the provider said. `text` is null when nothing is known and the provider never answered.
 * `bucket` is the one the user typed, if any. `roleRule` words the server's STS refusals on `roleArn`
 * by provider; the device form words its own and passes none.
 */
export function describeTestFailure(
    facts: ErrorFacts, provider: ProviderId, bucket?: string | null, roleRule?: RoleArnRule,
): TestFailure {
    const explained = explainProviderError(provider, facts);
    const sentCode = explained?.code ?? (facts.code ? CODE_ALIASES[facts.code] ?? facts.code : null);
    const refusal = roleRule && facts.field === 'roleArn' && STS_ROLE_REFUSALS.has(sentCode) ? roleRefusal(sentCode, roleRule) : null;
    const code = refusal?.code ?? sentCode;
    const field = refusal ? refusal.field : explained?.field ?? facts.field ?? (code ? CODE_FIELDS[code] : null) ?? null;
    const known = refusal?.words ?? wordingFor(code, bucket || facts.bucket, field);
    // STS's own words often name the principal or policy at fault.
    const said = refusal && known && facts.message ? providerSaid({ ...facts, code: null }, 'STS') : null;
    const text = said ? `${known.replace(/\.?$/, '.')} ${said}.`
        : known ?? (answered(facts) ? providerWords(facts, provider) : null);
    const fieldError = code && field ? withMessage({ field, errorCode: code }, known) : null;
    return { text, fieldError, ...(said ? { keepText: true } : {}) };
}

/** The field error, carrying `words` as its message where they are not the code's own translation. */
function withMessage(error: FieldError, words: string | null): FieldError {
    return words && words !== translation(error.errorCode) ? { ...error, message: words } : error;
}

/**
 * An STS refusal by role rule. MinIO marks no field: it assumes no role. InvalidRoleArn never asks
 * for the full ARN, whose shape the form has already checked.
 */
function roleRefusal(code: string, rule: RoleArnRule): { code: string; field: string | null; words: string | null } {
    if (code === 'InvalidRoleArn') {
        return { code: rule === 'aws' ? code : 'RoleArnRejected', field: 'roleArn', words: translation('RoleArnRejected') };
    }
    return { code, field: rule === 'optional' ? null : 'roleArn', words: ROLE_REFUSED[rule].form };
}

/** The server's field error outside the test (save, Apply CORS), worded as the test words it; null where no field is marked (MinIO). */
export function wordedForField(error: FieldError, roleRule?: RoleArnRule): FieldError | null {
    if (roleRule && error.field === 'roleArn' && STS_ROLE_REFUSALS.has(error.errorCode)) {
        const { code, field, words } = roleRefusal(error.errorCode, roleRule);
        return field ? withMessage({ field, errorCode: code }, words) : null;
    }
    const words = fieldWording(error.errorCode, error.field);
    return words ? { ...error, message: words } : error;
}

/**
 * Marks the failure's field where `visible` says the user can see it, and words the banner: short
 * when the marked field already explains the failure. No toast: it would only repeat the banner.
 */
export function reportTestFailure(
    form: FormGroup, failure: TestFailure, visible: (field: string) => boolean,
): { banner: string | null } {
    const error = failure.fieldError;
    const marked = !!error && !!form.controls[error.field] && visible(error.field);
    if (marked) {
        applyFieldErrors(form, [error]);
    }
    const short = marked && !failure.keepText && !BANNER_KEEPS_TEXT.has(error.errorCode) && FIELD_NAMES[error.field];
    const banner = short ? `check the ${short}` : failure.text;
    return { banner };
}

/** The wording for a code, naming the typed bucket or the field it is on where that helps. */
export function wordingFor(code: string | null, bucket: string | null | undefined, field?: string | null): string | null {
    const forField = fieldWording(code, field);
    if (forField) {
        return forField;
    }
    if (code === 'NoSuchBucket' && bucket) {
        return `No bucket named “${bucket}” on this account. Check the spelling.`;
    }
    if (code === 'ListBucketsDenied' || (code === 'AccessDenied' && !bucket)) {
        return 'These keys were refused when listing buckets.';
    }
    return translation(code);
}

/** The no-answer codes' usual words name the service endpoint; on the STS endpoint they name that. */
function fieldWording(code: string | null, field: string | null | undefined): string | null {
    return code && field === 'stsEndpoint' ? (stsEndpointTranslations as Record<string, string>)[code] ?? null : null;
}

function translation(code: string | null): string | null {
    return code ? (errorTranslations as Record<string, string>)[code] ?? null : null;
}

function providerWords(facts: ErrorFacts, provider: ProviderId): string {
    const who = providerLabel(provider) ?? 'The storage';
    if (facts.status >= 500) {
        return `${who} had a problem answering the test. ${providerFailed(facts, 'It')}`;
    }
    if (facts.message) {
        return `${who} refused the test. ${providerSaid(facts, 'It')}.`;
    }
    return `${providerSaid(facts, who)}. Check the endpoint and region, then test again.`;
}
