import { Injectable } from '@angular/core';
import { defer, forkJoin, Observable, of, throwError, timer } from 'rxjs';
import { catchError, finalize, map, retry, shareReplay, switchMap, tap, timeout } from 'rxjs/operators';
import { BrowserReadBlocked } from '../../../common/cors-remedy/browser-read-blocked';
import { corsVerdict } from '../../../common/cors-remedy/cors-verdict';
import {
    AllowReadOutcome, BrowserReadDiagnosis, corsFixFor, diagnoseRead, ReadEvidence,
} from '../../../common/cors-remedy/read-diagnosis';
import { CorsOutcome } from '../../../service/dto/CorsOutcome';
import { S3Connection } from '../../../service/dto/S3Connection';
import { isFederated } from '../../../common/federated-connection';
import { summarizeError } from '../../../../../service/app-messages.service';
import { contentEncodingOf } from '../object-attributes';
import { S3BackendConnectionService } from './s3-backend-connection.service';
import { S3BackendService } from './s3-backend.service';

/** How long each piece of evidence may take before it counts as none. */
export const EVIDENCE_TIMEOUT_MS = 5_000;

/** Retries after the rule goes in, about 5 s in all: a provider can be slow to apply it. */
const VERIFY_DELAYS_MS: readonly number[] = [0, 2_000, 3_000];

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * Finds out why the browser refused a read, and adds the app's CORS rule. Only account
 * connections are refused this way, so this talks to the backend directly.
 *
 * The probe repeats the failed fetch with `mode: 'no-cors'`, which skips CORS: any answer means
 * the bucket was reached. Chromium drops `Range` from such a request, so the probe aborts once the
 * headers arrive instead (`e2e/specs/web/no-cors-probe.spec.ts`).
 */
@Injectable({ providedIn: 'root' })
export class BrowserReadCorsService {
    /** Replaced in specs. */
    fetchFn: Fetch = (input, init) => fetch(input, init);
    /** Replaced in specs, which Karma serves over http. */
    pageProtocol = location.protocol;

    /** Applies in flight, by connection and bucket, so two places asking at once make one write. */
    private readonly applying = new Map<string, Observable<CorsOutcome>>();

    constructor(private connections: S3BackendConnectionService,
                private s3: S3BackendService) {
    }

    diagnose(failure: BrowserReadBlocked): Observable<BrowserReadDiagnosis> {
        return forkJoin({
            // From the list, the one place that says who owns a connection shared with you.
            connection: this.connections.getConnections(true).pipe(
                map(list => list.find(c => c.connectionId === failure.connectionId) ?? null),
                timeout(EVIDENCE_TIMEOUT_MS),
                catchError(() => of<S3Connection | null>(null))),
            rule: this.connections.getBucketCors(failure.connectionId, failure.bucket).pipe(
                timeout(EVIDENCE_TIMEOUT_MS),
                map(outcome => outcome?.bucket === failure.bucket && outcome.status ? outcome.status : 'unknown' as const),
                // An older backend, or a shared recipient the backend refuses.
                catchError(() => of('unknown' as const))),
            // A compressed object fails only a ranged read; a whole one decodes fine.
            contentEncoding: !failure.ranged ? of(false) : this.s3.getMetadata(failure.scope, failure.key).pipe(
                timeout(EVIDENCE_TIMEOUT_MS),
                map(metadata => !!contentEncodingOf(metadata)),
                catchError(() => of(false))),
            probe: defer(() => this.probe(failure.link)),
        }).pipe(map(({ connection, rule, contentEncoding, probe }) => ({
            bucket: failure.bucket,
            diagnosis: diagnoseRead({
                // A federated connection's provider owns the rule, even where the check
                // failed: Allow would only meet PROVIDER_MANAGED and blame the keys.
                probe, rule: isFederated(connection) ? 'PROVIDER_MANAGED' : rule, contentEncoding,
                httpEndpoint: isHttpFromPage(failure.link, this.pageProtocol)
                    || isHttpFromPage(connection?.serviceEndpoint, this.pageProtocol),
            }),
            fix: corsFixFor(connection),
            connectionName: connection?.connectionName ?? '',
        })));
    }

    /** Adds the rule, then checks a read passes on a fresh link, up to 3 times. Never errors. */
    allow(failure: BrowserReadBlocked): Observable<AllowReadOutcome> {
        return this.applyRule(failure.connectionId, failure.bucket).pipe(
            switchMap((outcome): Observable<AllowReadOutcome> => corsVerdict(outcome) !== 'written'
                ? of({ result: 'refused', reason: outcome?.error ?? null })
                : this.verify(failure).pipe(
                    map((): AllowReadOutcome => ({ result: 'worked' })),
                    catchError(() => of<AllowReadOutcome>({ result: 'still-failing' })))),
        );
    }

    /**
     * Adds the rule to one bucket and drops its cached read links once it is in. Never errors: a
     * request the backend refuses comes back as a FAILED outcome.
     */
    applyRule(connectionId: string, bucket: string): Observable<CorsOutcome> {
        const key = JSON.stringify([connectionId, bucket]);
        let apply$ = this.applying.get(key);
        if (!apply$) {
            apply$ = this.connections.setBucketCors(connectionId, bucket).pipe(
                tap(outcome => {
                    if (corsVerdict(outcome) === 'written') { this.s3.forgetReadLinks(connectionId, bucket); }
                }),
                catchError(error => of<CorsOutcome>({
                    bucket, status: 'FAILED',
                    // The backend refuses anyone but the owner.
                    error: error?.status === 403 ? 'Only the owner of this connection can change its CORS rules.'
                        : summarizeError(error, 'The server could not change the CORS rules'),
                })),
                finalize(() => this.applying.delete(key)),
                shareReplay({ bufferSize: 1, refCount: true }));
            this.applying.set(key, apply$);
        }
        return apply$;
    }

    /** Completes once a CORS read of the first byte is answered; errors after the last try. */
    private verify(failure: BrowserReadBlocked): Observable<void> {
        let attempt = 0;
        return defer(() => timer(VERIFY_DELAYS_MS[attempt++] ?? 0)).pipe(
            switchMap(() => this.s3.getInternalPresignedLink(failure.scope, failure.key)),
            switchMap(({ presignedLink }: { presignedLink?: string }) => presignedLink
                ? this.readable(presignedLink)
                : throwError(() => new Error('No link'))),
            retry(VERIFY_DELAYS_MS.length - 1),
        );
    }

    /** Any status counts: the page could read the answer, so CORS let it through. */
    private async readable(link: string): Promise<void> {
        const abort = new AbortController();
        // A storage that stops answering counts as a failed try, not a wait without end.
        const giveUp = setTimeout(() => abort.abort(), EVIDENCE_TIMEOUT_MS);
        try {
            await this.fetchFn(link, {
                headers: { Range: 'bytes=0-0' }, credentials: 'omit', cache: 'no-store', signal: abort.signal,
            });
        } finally {
            clearTimeout(giveUp);
            abort.abort();
        }
    }

    private async probe(link: string | undefined): Promise<ReadEvidence['probe']> {
        if (!link) { return 'unknown'; }
        const abort = new AbortController();
        let timedOut = false;
        // A timer rather than AbortSignal.timeout, so specs can drive it with a fake clock.
        const giveUp = setTimeout(() => { timedOut = true; abort.abort(); }, EVIDENCE_TIMEOUT_MS);
        try {
            await this.fetchFn(link, { mode: 'no-cors', credentials: 'omit', cache: 'no-store', signal: abort.signal });
            return 'reached';
        } catch {
            return timedOut ? 'unknown' : 'unreachable';
        } finally {
            clearTimeout(giveUp);
            // Stop the body once the headers are in.
            abort.abort();
        }
    }
}

/** An http link from an https page is mixed content, blocked before CORS is asked. */
export function isHttpFromPage(url: string | undefined | null, page: string): boolean {
    return page === 'https:' && !!url && /^http:\/\//i.test(url.trim());
}
