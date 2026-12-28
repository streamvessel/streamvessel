import { Injectable } from '@angular/core';
import { ReportAttempt } from '../common/connection-report';
import { RedactionContext, redactConnection, serializeError } from '../common/connection-report-redaction';

/**
 * Identifies "the same failure again": same outcome, same error, same settings. Shared so
 * the offer threshold and the size guard's repeat-collapsing cannot drift apart.
 */
export function attemptSignature(a: ReportAttempt): string {
    const response = a.error?.fields?.['$response'] as { statusCode?: number } | undefined;
    return [a.outcome, a.error?.name, a.error?.phase, response?.statusCode,
        JSON.stringify(a.connection)].join('|');
}

export interface RecordInput {
    operation: ReportAttempt['operation'];
    outcome: ReportAttempt['outcome'];
    form: any;
    ctx: RedactionContext;
    durationMs: number;
    error?: unknown;
}

/** Provided on S3LocalConnectionComponent, not in root. */
@Injectable()
export class ConnectionAttemptRecorder {

    private records: ReportAttempt[] = [];

    /**
     * Redacts and scrubs here, not at send time. This is the only point where the raw
     * form values and the error text that may contain them coexist: the form changes
     * between retries, and the dialog that sends holds only redacted snapshots.
     */
    record(input: RecordInput): void {
        const values = {
            secretKey: input.form?.secretKey,
            externalId: input.form?.externalId,
            accessKey: input.form?.accessKey,
        };
        const attempt: ReportAttempt = {
            at: new Date().toISOString(),
            durationMs: input.durationMs,
            operation: input.operation,
            outcome: input.outcome,
            connection: redactConnection(input.form ?? {}, input.ctx),
        };
        if (input.error) attempt.error = serializeError(input.error, values);
        this.records.push(attempt);
    }

    attempts(): ReportAttempt[] {
        return [...this.records];
    }

    /**
     * Failures that are not carbon copies of the one before them — the settings changed,
     * or the error came back different. `invalid-form` never counts: a required field left
     * empty is the form working, not a problem support can help with.
     *
     * Repeats are excluded so the count measures being stuck rather than clicking twice.
     */
    distinctFailures(): number {
        let count = 0;
        let previous: string | null = null;
        for (const attempt of this.records) {
            if (attempt.outcome === 'success' || attempt.outcome === 'invalid-form') continue;
            const key = attemptSignature(attempt);
            if (key !== previous) count++;
            previous = key;
        }
        return count;
    }

    clear(): void {
        this.records = [];
    }
}
