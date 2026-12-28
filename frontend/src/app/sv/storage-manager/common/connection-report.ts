import { EndpointBucketDetection } from '@stream-vessel/s3-endpoint-kit';

/**
 * Classified on the trimmed value, first match wins. `other` is the interesting
 * case: a quote or backslash survived the paste.
 */
export type CharsetClass = 'upper-alnum' | 'lower-alnum' | 'mixed-alnum' | 'base64ish' | 'other';

export interface KeyFingerprint {
    prefix: string;
    length: number;
    charset: CharsetClass;
    hasWhitespace: boolean;
}

export interface SecretShape {
    length: number;
    charset: CharsetClass;
    hasWhitespace: boolean;
    hasNewline: boolean;
    looksUrlEncoded: boolean;
}

export interface RedactedConnection {
    mode: 'create' | 'edit';
    provider: string;
    inferredProvider: string;
    serviceEndpoint: string;
    resolvedUrl: string;
    secureTransfer: boolean;
    pathStyle: boolean;
    region: string;
    bucketPath: string;
    bucketList: string;
    assumeRole: boolean;
    roleArn: string | null;
    hasExternalId: boolean;
    stsEndpoint: string;
    accessKey: KeyFingerprint | null;
    secretKey: SecretShape | null;
    formValid: boolean;
    invalidControls: { control: string; errors: string[] }[];
    hostOrigins: string[];
    hostGranted: boolean;
    endpointBucketDetection: EndpointBucketDetection | null;
}

export interface SerializedError {
    name: string;
    message: string;
    phase?: 'assume-role' | 'head-bucket' | 'list-objects';
    sdkOperation?: string;
    fields: Record<string, unknown>;
    cause?: SerializedError;
    responseBody?: string;
    probe?: { headBucket?: SerializedError };
}

export interface ReportAttempt {
    at: string;
    lastAt?: string;
    durationMs: number;
    operation: 'test' | 'create' | 'update';
    outcome: 'success' | 'error' | 'permission-denied' | 'invalid-form';
    repeated?: number;
    degraded?: boolean;
    connection: RedactedConnection;
    error?: SerializedError;
}

export interface ReportClient {
    target: 'extension' | 'web' | 'desktop';
    appVersion?: string;
    userAgent: string;
    platform: string;
    language: string;
    timeZone: string;
    online: boolean;
}

/** What build() produces on the click, and what the expander previews. No contact yet. */
export interface ConnectionIssueReportDraft {
    reportId: string;
    schemaVersion: 1;
    createdAt: string;
    client: ReportClient;
    attempts: ReportAttempt[];
    omittedAttempts?: number;
}

/** What send() puts on the wire. */
export interface ConnectionIssueReport extends ConnectionIssueReportDraft {
    contact: { email: string; note?: string };
}
