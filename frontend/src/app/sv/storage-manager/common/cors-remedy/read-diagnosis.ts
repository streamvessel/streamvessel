import { CorsStatus } from '../../service/dto/CorsOutcome';

/**
 * What is known about a refused read. `probe`: the link fetched with `mode: 'no-cors'`,
 * which skips CORS; 'reached' if the bucket answered at all. `rule`: the backend's check of the
 * bucket's CORS rule for this app. Either is 'unknown' when it could not be learned.
 */
export interface ReadEvidence {
    probe: 'reached' | 'unreachable' | 'unknown';
    rule: CorsStatus | 'unknown';
    httpEndpoint: boolean;
    contentEncoding: boolean;
}

/** Why CORS is ruled out, for the wording of the not-CORS state. */
export type NotCorsReason = 'http' | 'not-supported' | 'content-encoding' | 'rule-present' | 'provider-managed';

export type ReadDiagnosis =
    /** `sure`: the probe reached the bucket and it has no rule for this app. Otherwise one signal only. */
    | { kind: 'cors'; sure: boolean }
    | { kind: 'unreachable' }
    | { kind: 'not-cors'; reason: NotCorsReason };

export function diagnoseRead(evidence: ReadEvidence): ReadDiagnosis {
    if (evidence.httpEndpoint) { return { kind: 'not-cors', reason: 'http' }; }
    if (evidence.rule === 'NOT_SUPPORTED') { return { kind: 'not-cors', reason: 'not-supported' }; }
    if (evidence.contentEncoding) { return { kind: 'not-cors', reason: 'content-encoding' }; }
    if (evidence.probe === 'unreachable') { return { kind: 'unreachable' }; }
    if (evidence.rule === 'CONFIGURED') { return { kind: 'not-cors', reason: 'rule-present' }; }
    // A federated connection's provider sets the rule: the app can neither read nor add it.
    if (evidence.rule === 'PROVIDER_MANAGED') { return { kind: 'not-cors', reason: 'provider-managed' }; }
    return { kind: 'cors', sure: evidence.probe === 'reached' && evidence.rule === 'NOT_CONFIGURED' };
}

/** Who may add the rule: the owner ('confirm' if they turned automatic CORS off), or not a recipient ('ask-owner'). */
export type CorsFix = 'apply' | 'confirm' | 'ask-owner';

export function corsFixFor(connection: { owned?: boolean; corsAllowed?: boolean } | null | undefined): CorsFix {
    if (connection?.owned === false) { return 'ask-owner'; }
    return connection?.corsAllowed === false ? 'confirm' : 'apply';
}

/** What `Connector.diagnoseBrowserRead` answers: the likely cause and the fix on offer. */
export interface BrowserReadDiagnosis {
    bucket: string;
    diagnosis: ReadDiagnosis;
    fix: CorsFix;
    /** Shown in the confirmation that turns automatic CORS back on. */
    connectionName: string;
}

/** What `Connector.allowBrowserRead` came to. */
export type AllowReadOutcome =
    | { result: 'worked' }
    | { result: 'still-failing' }
    /** `reason`: the provider's own words, when it gave any. */
    | { result: 'refused'; reason: string | null };
