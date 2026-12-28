import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpContext } from '@angular/common/http';
import { Observable, from, throwError } from 'rxjs';
import { switchMap } from 'rxjs/operators';
import { RuntimeInfo } from '../../../service/runtime/runtime-info';
import { backendBase, backendHostLabel, backendOriginPattern } from '../../../service/backend-url';
import { SKIP_RETRY } from '../../../interceptors/http-context-tokens';
import { HostAccessService } from './host-access.service';
import { attemptSignature } from './connection-attempt-recorder';
import { ConnectionIssueReport, ConnectionIssueReportDraft, ReportAttempt, SerializedError } from '../common/connection-report';
import { targetName } from '../../../service/target';

const MAX_BYTES = 256 * 1024;
/** send() attaches `contact` after the guard: a 254-char email and a 2000-char note that scrubbing can expand tenfold. */
const CONTACT_RESERVE = 24 * 1024;
const MAX_DRAFT_BYTES = MAX_BYTES - CONTACT_RESERVE;
const DEGRADED_STRING = 512;
const HARD_STRING = 256;
const MAX_ERROR_DEPTH = 6;
const MAX_CLIP_DEPTH = 8;

@Injectable({ providedIn: 'root' })
export class ConnectionIssueReportService {

    private http = inject(HttpClient);
    private runtimeInfo = inject(RuntimeInfo);
    private hostAccess = inject(HostAccessService);

    build(attempts: ReportAttempt[]): ConnectionIssueReportDraft {
        const draft: ConnectionIssueReportDraft = {
            reportId: crypto.randomUUID(),
            schemaVersion: 1,
            createdAt: new Date().toISOString(),
            client: {
                target: targetName(),
                appVersion: this.runtimeInfo.getVersion(),
                userAgent: navigator.userAgent,
                platform: navigator.platform,
                language: navigator.language,
                timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
                online: navigator.onLine,
            },
            attempts,
        };
        return this.applySizeGuard(draft);
    }

    send(draft: ConnectionIssueReportDraft, contact: { email: string; note?: string }): Observable<{ reportId: string }> {
        const payload: ConnectionIssueReport = { ...draft, contact };
        const host = backendHostLabel();
        const reason = `To send this report, Stream Vessel needs permission to reach ${host}.`;
        return from(this.hostAccess.ensureOrigins(host, [backendOriginPattern()], reason)).pipe(
            switchMap(granted => granted
                ? this.http.post<{ reportId: string }>(
                    `${backendBase()}/support/connection-report`,
                    payload,
                    { context: new HttpContext().set(SKIP_RETRY, true) })
                : throwError(() => new Error('permission-denied'))),
        );
    }

    /** Real bytes, never JSON.stringify().length: the backend's 413 and the preview both count UTF-8. */
    private applySizeGuard(draft: ConnectionIssueReportDraft): ConnectionIssueReportDraft {
        const size = (d: ConnectionIssueReportDraft) => new Blob([JSON.stringify(d)]).size;
        if (size(draft) <= MAX_DRAFT_BYTES) return draft;

        draft.attempts = this.collapse(draft.attempts);
        if (size(draft) <= MAX_DRAFT_BYTES) return draft;

        draft.attempts = draft.attempts.map(a => this.degrade(a));
        if (size(draft) <= MAX_DRAFT_BYTES) return draft;

        const keepHead = 3, keepTail = 3;
        if (draft.attempts.length > keepHead + keepTail) {
            this.announceOmitted(draft, draft.attempts.length - keepHead - keepTail);
            draft.attempts = [...draft.attempts.slice(0, keepHead), ...draft.attempts.slice(-keepTail)];
            if (size(draft) <= MAX_DRAFT_BYTES) return draft;
        }

        // The connection snapshot is untouched by every step above, and bucketList is
        // unbounded user input — so one attempt can outlast all three.
        this.announceOmitted(draft, draft.attempts.length - 1);
        draft.attempts = draft.attempts.slice(-1).map(a => ({ ...this.clipStrings(a), degraded: true }));
        if (size(draft) <= MAX_DRAFT_BYTES) return draft;

        this.announceOmitted(draft, draft.attempts.length);
        draft.attempts = [];
        return draft;
    }

    private announceOmitted(draft: ConnectionIssueReportDraft, count: number): void {
        if (count > 0) draft.omittedAttempts = (draft.omittedAttempts ?? 0) + count;
    }

    private clipStrings<T>(value: T, depth = 0): T {
        if (typeof value === 'string') {
            return (value.length > HARD_STRING ? `${value.slice(0, HARD_STRING)}…[truncated]` : value) as T;
        }
        if (value === null || typeof value !== 'object' || depth >= MAX_CLIP_DEPTH) return value;
        if (Array.isArray(value)) return value.map(item => this.clipStrings(item, depth + 1)) as T;
        const out: Record<string, unknown> = {};
        for (const key of Object.keys(value)) out[key] = this.clipStrings(value[key], depth + 1);
        return out as T;
    }

    private collapse(attempts: ReportAttempt[]): ReportAttempt[] {
        const out: ReportAttempt[] = [];
        for (const attempt of attempts) {
            const previous = out[out.length - 1];
            if (previous && attemptSignature(previous) === attemptSignature(attempt)) {
                previous.repeated = (previous.repeated ?? 1) + 1;
                previous.lastAt = attempt.at;
                continue;
            }
            out.push({ ...attempt });
        }
        return out;
    }

    private degrade(attempt: ReportAttempt): ReportAttempt {
        if (!attempt.error) return attempt;
        return { ...attempt, degraded: true, error: this.degradeError(attempt.error) };
    }

    /** `cause` and `probe.headBucket` carry their own fields and body, and probe is where this branch puts the HeadBucket advisory. */
    private degradeError(error: SerializedError, depth = 0): SerializedError {
        const deeper = depth < MAX_ERROR_DEPTH;
        return {
            ...error,
            message: error.message?.slice(0, DEGRADED_STRING),
            responseBody: error.responseBody?.slice(0, DEGRADED_STRING),
            fields: {},
            cause: error.cause && deeper ? this.degradeError(error.cause, depth + 1) : undefined,
            probe: error.probe?.headBucket && deeper
                ? { headBucket: this.degradeError(error.probe.headBucket, depth + 1) }
                : undefined,
        };
    }
}
