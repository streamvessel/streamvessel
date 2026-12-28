import { HttpErrorResponse } from '@angular/common/http';
import { errorFacts } from './storage-error-facts';
import { HintContext, testFailureHint } from './test-failure-hint';

describe('testFailureHint', () => {

    const sdk = (name: string) => errorFacts({ name });
    const on = (context: Partial<HintContext>): HintContext => ({ providerIsDefault: false, ...context });

    describe('wrong-provider', () => {
        const awsByDefault = on({ provider: 'aws', bucketPath: '', providerIsDefault: true });

        it('is offered when AWS rejects the key and AWS was never chosen', () => {
            expect(testFailureHint(sdk('InvalidAccessKeyId'), awsByDefault)).toBe('wrong-provider');
            expect(testFailureHint(sdk('InvalidClientTokenId'), awsByDefault)).toBe('wrong-provider');
        });

        it('is not offered once the user picked AWS themselves, or for a saved connection', () => {
            expect(testFailureHint(sdk('InvalidAccessKeyId'), on({ provider: 'aws' }))).toBeNull();
        });

        it('is not offered for another provider', () => {
            expect(testFailureHint(sdk('InvalidAccessKeyId'), on({ provider: 'r2', providerIsDefault: true }))).toBeNull();
        });

        it('is not offered for another error', () => {
            expect(testFailureHint(sdk('SignatureDoesNotMatch'), awsByDefault)).toBeNull();
        });

        // The key field names that provider itself, with a button; the hint would say it twice.
        it('is not offered when the key\'s shape already names a provider', () => {
            expect(testFailureHint(sdk('InvalidAccessKeyId'), { ...awsByDefault, suggestedProvider: 'r2' })).toBeNull();
        });

        it('counts a rejection the kit explains, such as R2\'s wrong-length key', () => {
            const facts = errorFacts({
                name: 'InvalidArgument', message: 'Credential access key has length 64, should be 32',
                $metadata: { httpStatusCode: 400 },
            });
            expect(testFailureHint(facts, awsByDefault)).toBe('wrong-provider');
        });
    });

    describe('bucket-path', () => {
        it('is offered when a test without a bucket path is denied', () => {
            expect(testFailureHint(sdk('AccessDenied'), on({ provider: 'r2', bucketPath: '' }))).toBe('bucket-path');
            expect(testFailureHint(sdk('AccessDeniedException'), on({ provider: 'aws' }))).toBe('bucket-path');
        });

        it('is not offered when a bucket path is set', () => {
            expect(testFailureHint(sdk('AccessDenied'), on({ bucketPath: 'photos/2026', phase: 'head-bucket' }))).toBeNull();
        });

        it('is offered when the bucket path holds only slashes', () => {
            expect(testFailureHint(sdk('AccessDenied'), on({ bucketPath: '/' }))).toBe('bucket-path');
        });

        // A refused sts:AssumeRole is a trust policy, which no bucket path fixes.
        it('is not offered for the assume-role phase', () => {
            expect(testFailureHint(sdk('AccessDenied'), on({ bucketPath: '', phase: 'assume-role' }))).toBeNull();
        });
    });

    it('offers nothing for an unrelated failure', () => {
        expect(testFailureHint(sdk('HostNameError'), on({ provider: 'aws', providerIsDefault: true }))).toBeNull();
        expect(testFailureHint(errorFacts(null), on({}))).toBeNull();
    });

    it('reads the server\'s answer the same way', () => {
        const backend = (errorCode: string) => errorFacts(new HttpErrorResponse({
            status: 422, error: { fieldErrors: [{ field: null, errorCode }] },
        }));
        expect(testFailureHint(backend('InvalidAccessKeyId'), on({ provider: 'aws', providerIsDefault: true }))).toBe('wrong-provider');
        expect(testFailureHint(backend('ListBucketsDenied'), on({ provider: 'r2', bucketPath: '' }))).toBe('bucket-path');
    });
});
