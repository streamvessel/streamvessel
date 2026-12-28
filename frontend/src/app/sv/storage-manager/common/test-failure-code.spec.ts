import { testFailureCode } from './test-failure-code';

describe('testFailureCode', () => {

    it('passes known SDK names through', () => {
        expect(testFailureCode({ name: 'NoSuchBucket' })).toBe('NoSuchBucket');
        expect(testFailureCode({ name: 'SignatureDoesNotMatch' })).toBe('SignatureDoesNotMatch');
        expect(testFailureCode({ name: 'HostNameError' })).toBe('HostNameError');
    });

    // An unrecognised provider must not be able to push arbitrary text into GA4.
    it('collapses anything that is not identifier-shaped to other', () => {
        expect(testFailureCode({ name: 'user@example.com leaked' })).toBe('other');
        expect(testFailureCode({ name: 'Bucket my-bucket not found' })).toBe('other');
        expect(testFailureCode({ name: 'lowercaseCode' })).toBe('other');
        expect(testFailureCode({ name: 'XY' })).toBe('other');
        expect(testFailureCode({ name: 'A' + 'b'.repeat(64) })).toBe('other');
        expect(testFailureCode(null)).toBe('other');
        expect(testFailureCode({})).toBe('other');
    });

    // The MinIO failures recorded as `other` were real S3 codes the allowlist dropped.
    it('passes an unknown but identifier-shaped code through', () => {
        expect(testFailureCode({ name: 'XMinioServerNotInitialized' })).toBe('XMinioServerNotInitialized');
        expect(testFailureCode({ name: 'InvalidBucketName' })).toBe('InvalidBucketName');
        expect(testFailureCode({ name: 'Abc' })).toBe('Abc');
        expect(testFailureCode({ name: 'A' + 'b'.repeat(63) })).toBe('A' + 'b'.repeat(63));
    });

    // Without this the one failure the host-unreachable block exists for records as `other`.
    it('names an unreachable STS host distinctly', () => {
        expect(testFailureCode({ name: 'TypeError', phase: 'assume-role' })).toBe('StsUnreachable');
    });

    it('does not claim StsUnreachable for a TypeError from anywhere else', () => {
        expect(testFailureCode({ name: 'TypeError' })).toBe('TypeError');
    });

    // An STS failure must not read as the S3 failure of the same name.
    describe('in the assume-role phase', () => {
        const sts = (name: string) => testFailureCode({ name, phase: 'assume-role' });

        it('names an unreachable STS host even after the HostNameError remap', () => {
            expect(sts('HostNameError')).toBe('StsUnreachable');
        });

        it('maps each STS error to its own Sts* code', () => {
            expect(sts('AccessDenied')).toBe('StsAccessDenied');
            expect(sts('AccessDeniedException')).toBe('StsAccessDenied');
            expect(sts('InvalidClientTokenId')).toBe('StsInvalidClientTokenId');
            expect(sts('InvalidAccessKeyId')).toBe('StsInvalidClientTokenId');
            expect(sts('MalformedPolicyDocumentException')).toBe('StsMalformedPolicyDocument');
            expect(sts('MalformedPolicyDocument')).toBe('StsMalformedPolicyDocument');
            expect(sts('RegionDisabledException')).toBe('StsRegionDisabled');
            expect(sts('ExpiredToken')).toBe('StsExpiredToken');
            expect(sts('ExpiredTokenException')).toBe('StsExpiredToken');
            expect(sts('SignatureDoesNotMatch')).toBe('StsSignatureDoesNotMatch');
            expect(sts('AuthorizationHeaderMalformed')).toBe('StsAuthorizationHeaderMalformed');
        });

        it('collapses any other STS failure to StsOther, identifier-shaped or not', () => {
            expect(sts('IDPCommunicationError')).toBe('StsOther');
            expect(sts('something with spaces')).toBe('StsOther');
            expect(testFailureCode({ phase: 'assume-role' })).toBe('StsOther');
        });

        // The role was assumed; the S3 call it then made is what failed.
        it('keeps the S3 code for a failure outside that phase', () => {
            expect(testFailureCode({ name: 'AccessDenied', phase: 'list-buckets' })).toBe('AccessDenied');
            expect(testFailureCode({ name: 'AccessDenied' })).toBe('AccessDenied');
        });
    });

    // Account connections fail as HttpErrorResponse, with what failed in the server's body.
    it('reads the code of a backend test failure from its body', () => {
        const failure = (errorCode: string) => ({ name: 'HttpErrorResponse', status: 422, error: { fieldErrors: [{ field: 'accessKey', errorCode }] } });
        expect(testFailureCode(failure('InvalidAccessKeyId'))).toBe('InvalidAccessKeyId');
        expect(testFailureCode(failure('UnknownHost'))).toBe('UnknownHost');
    });

    // The server falls back to the exception's message when a provider sends no code.
    it('collapses a backend message posing as a code to other', () => {
        const err = { name: 'HttpErrorResponse', status: 422,
            error: { fieldErrors: [{ field: null, errorCode: 'Unable to reach s3.example.com: user@example.com' }] } };
        expect(testFailureCode(err)).toBe('other');
    });

    it('reports a backend HTTP failure with no field errors as other', () => {
        expect(testFailureCode({ name: 'HttpErrorResponse', status: 500 })).toBe('other');
    });
});
