import { CorsOutcome } from '../../service/dto/CorsOutcome';

/**
 * What a CORS write on one bucket came to: 'written'; 'hopeless' when it provably won't stick
 * (FAILED, NOT_SUPPORTED); 'unverified' otherwise, PROVIDER_MANAGED included: the provider owns the
 * rule and no write was made, which proves nothing about the bucket. Shared by uploads and reads.
 */
export type CorsVerdict = 'written' | 'hopeless' | 'unverified';

export function corsVerdict(outcome: CorsOutcome | null | undefined): CorsVerdict {
    switch (outcome?.status) {
        case 'CONFIGURED': return 'written';
        case 'FAILED':
        case 'NOT_SUPPORTED': return 'hopeless';
        default: return 'unverified';
    }
}

/** The outcome for `bucket` among a connection-wide apply's, or null. */
export function outcomeFor(outcomes: CorsOutcome[] | null | undefined, bucket: string): CorsOutcome | null {
    return Array.isArray(outcomes) ? outcomes.find(o => o?.bucket === bucket) ?? null : null;
}
