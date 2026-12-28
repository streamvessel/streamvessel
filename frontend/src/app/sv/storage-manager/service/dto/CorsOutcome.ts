/**
 * `PROVIDER_MANAGED`: a federated connection's storage provider sets CORS itself, and Stream Vessel
 * never reads or writes it. It counts as working, like CONFIGURED.
 */
export type CorsStatus = 'CONFIGURED' | 'NOT_CONFIGURED' | 'NOT_SUPPORTED' | 'FAILED' | 'SKIPPED' | 'PROVIDER_MANAGED';

export interface CorsOutcome {
    bucket: string;
    status: CorsStatus;
    error: string | null;
}
