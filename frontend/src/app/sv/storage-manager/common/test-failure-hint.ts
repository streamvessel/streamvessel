import { explainProviderError, parseBucketPath, ProviderId } from '@stream-vessel/s3-endpoint-kit';
import { ErrorFacts } from './storage-error-facts';

/**
 * A likelier cause than the error's own name, from what the form held when the test ran.
 * - `wrong-provider`: AWS rejected the key, AWS is only selected because the dialog opened on it,
 *   and the key's shape names no other provider (the key field suggests that one itself).
 * - `bucket-path`: a key that cannot list every bucket, tested without naming one.
 */
export type TestFailureHint = 'wrong-provider' | 'bucket-path';

export interface HintContext {
    provider?: ProviderId;
    bucketPath?: string;
    /** AWS is selected only because the dialog opened on it. */
    providerIsDefault: boolean;
    suggestedProvider?: ProviderId | null;
    /** The step of a device test that failed, where it names one. */
    phase?: string;
}

const REJECTED_KEY_CODES = new Set(['InvalidAccessKeyId', 'InvalidClientTokenId', 'MalformedAccessKey']);
const LISTING_DENIED_CODES = new Set(['AccessDenied', 'AccessDeniedException', 'ListBucketsDenied']);

export function testFailureHint(facts: ErrorFacts, context: HintContext): TestFailureHint | null {
    const code = (context.provider && explainProviderError(context.provider, facts)?.code) || facts.code;
    if (REJECTED_KEY_CODES.has(code) && context.provider === 'aws' && context.providerIsDefault
        && !context.suggestedProvider) {
        return 'wrong-provider';
    }
    if (LISTING_DENIED_CODES.has(code) && context.phase !== 'assume-role' && !parseBucketPath(context.bucketPath).bucket) {
        return 'bucket-path';
    }
    return null;
}
