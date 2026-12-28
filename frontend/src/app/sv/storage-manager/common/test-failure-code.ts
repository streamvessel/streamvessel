/**
 * A failure in the assume-role phase is STS's, not S3's, so it gets a code of its own: an
 * `AccessDenied` there is a trust policy, not a bucket policy. Anything unlisted is `StsOther`.
 */
const STS_CODES: Readonly<Record<string, string>> = {
    TypeError: 'StsUnreachable',
    HostNameError: 'StsUnreachable',
    AccessDenied: 'StsAccessDenied',
    AccessDeniedException: 'StsAccessDenied',
    InvalidClientTokenId: 'StsInvalidClientTokenId',
    InvalidAccessKeyId: 'StsInvalidClientTokenId',
    MalformedPolicyDocument: 'StsMalformedPolicyDocument',
    MalformedPolicyDocumentException: 'StsMalformedPolicyDocument',
    RegionDisabledException: 'StsRegionDisabled',
    ExpiredToken: 'StsExpiredToken',
    ExpiredTokenException: 'StsExpiredToken',
    // What MinIO and Ceph STS answer a wrong secret or a region they do not sign for.
    SignatureDoesNotMatch: 'StsSignatureDoesNotMatch',
    AuthorizationHeaderMalformed: 'StsAuthorizationHeaderMalformed',
};

/** An S3-style error code: one word, no spaces, punctuation or lower-case start, so it carries no text. */
const IDENTIFIER = /^[A-Z][A-Za-z0-9]{2,63}$/;

/**
 * Only identifier-shaped codes pass, so an unrecognised provider cannot put arbitrary text
 * into analytics — which matters twice over for an account connection: the server passes a
 * provider's code through as the field error's, and falls back to the exception's message
 * where there is none, and no message is identifier-shaped.
 */
export function testFailureCode(err: any): string {
    const name = err?.name;
    if (err?.phase === 'assume-role') {
        return Object.prototype.hasOwnProperty.call(STS_CODES, name) ? STS_CODES[name] : 'StsOther';
    }
    // An account connection fails as an HttpErrorResponse; what failed is in the body.
    const code = name === 'HttpErrorResponse' ? err?.error?.fieldErrors?.[0]?.errorCode : name;
    return typeof code === 'string' && IDENTIFIER.test(code) ? code : 'other';
}
