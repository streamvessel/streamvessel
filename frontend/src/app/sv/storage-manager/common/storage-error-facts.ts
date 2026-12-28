import { HttpErrorResponse } from '@angular/common/http';
import { getProviderTemplate, ProviderErrorFacts, ProviderId } from '@stream-vessel/s3-endpoint-kit';

/** Codes that stand for "no code": the SDK's for a body-less answer, the server's for a codeless refusal. */
const PLACEHOLDERS = new Set(['Unknown', 'UnknownError', 'StorageRejected']);

/** `status` is the provider's: set only when the provider answered. */
export interface ErrorFacts extends ProviderErrorFacts {
    /** The field the server blamed, if any. */
    field: string | null;
    /** The status of the response this app read: the server's, the SDK's, or another client's. */
    responseStatus: number | null;
    /** The bucket the provider's answer names, where it names one. */
    bucket: string | null;
}

/** One reading of the server's HTTP error and a device connection's SDK error alike. */
export function errorFacts(err: any): ErrorFacts {
    if (err instanceof HttpErrorResponse) {
        const body = err.error;
        const first = body?.fieldErrors?.[0];
        return {
            code: realCode(first?.errorCode ?? body?.code),
            field: first?.field ?? null,
            status: body?.provider?.status ?? null,
            message: body?.provider?.message ?? null,
            responseStatus: err.status,
            bucket: null,
        };
    }
    const status: number | null = err?.$metadata?.httpStatusCode ?? null;
    const code = realCode(err?.Code ?? err?.name);
    const text: string | undefined = err?.message;
    return {
        code,
        field: null,
        status,
        message: status && text && !PLACEHOLDERS.has(text) && text !== code ? text : null,
        responseStatus: status ?? err?.status ?? null,
        bucket: err?.BucketName ?? null,
    };
}

export function answered(facts: ErrorFacts): boolean {
    return facts.status != null;
}

/** The provider's name for a sentence, or null where it is not known. */
export function providerLabel(provider: ProviderId | null | undefined): string | null {
    return provider && provider !== 'other' ? getProviderTemplate(provider).label : null;
}

/**
 * The provider's own words with its code and status, or its status when it gave none. One clause,
 * no closing full stop: the caller ends the sentence.
 */
export function providerSaid(facts: ProviderErrorFacts, speaker = 'The storage', verb = 'said'): string {
    if (facts.message) {
        const reference = [facts.code, facts.status ? `HTTP ${facts.status}` : null].filter(Boolean).join(' · ');
        return `${speaker} ${verb}: “${facts.message}”` + (reference ? ` (${reference})` : '');
    }
    const code = facts.code ? ` (${facts.code})` : '';
    return facts.status
        ? `${speaker} answered HTTP ${facts.status} without saying why${code}`
        : `${speaker} did not say why${code}`;
}

/** A provider's own failure (5xx) and what to do about it. */
export function providerFailed(facts: ProviderErrorFacts, speaker: string): string {
    const said = facts.message ? providerSaid(facts, speaker, 'answered') : `${speaker} answered HTTP ${facts.status}`;
    return `${said}. Try again in a moment.`;
}

function realCode(code: string | null | undefined): string | null {
    return code && !PLACEHOLDERS.has(code) ? code : null;
}
