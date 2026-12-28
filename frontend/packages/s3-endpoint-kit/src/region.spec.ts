import { bucketRegionHeader, parseRegionFromError, regionMismatchFromError, statedRegion } from './region';

describe('parseRegionFromError', () => {
    it('reads err.Region on a refusal about the region', () => {
        expect(parseRegionFromError({ name: 'AuthorizationHeaderMalformed', Region: 'eu-west-1' })).toBe('eu-west-1');
    });

    it('ignores $metadata.headers', () => {
        expect(parseRegionFromError({ $metadata: { headers: { 'x-amz-bucket-region': 'ap-south-1' } } }))
            .toBeUndefined();
    });

    it("parses \"expecting '<region>'\" from the message", () => {
        expect(parseRegionFromError({ message: "the region 'us-east-1' is wrong; expecting 'eu-central-1'" }))
            .toBe('eu-central-1');
    });

    it('returns undefined when there is no region hint', () => {
        expect(parseRegionFromError({ name: 'AccessDenied', message: 'denied' })).toBeUndefined();
    });

    // The shape a REAL @aws-sdk/client-s3 3.927 error has for a cross-region 301: no `Region` in
    // the body, no `headers` on `$metadata`, and the region only on the non-enumerable `$response`.
    it('reads x-amz-bucket-region off $response', () => {
        const realSdkError: any = {
            name: 'PermanentRedirect',
            Code: 'PermanentRedirect',
            Endpoint: 'eu-bucket.s3.eu-central-1.amazonaws.com',
            message: 'The bucket you are attempting to access must be addressed using the specified endpoint.',
            $metadata: { httpStatusCode: 301, requestId: 'ABC123', extendedRequestId: 'def456', attempts: 1, totalRetryDelay: 0 },
        };
        Object.defineProperty(realSdkError, '$response', {
            value: { headers: { 'x-amz-bucket-region': 'eu-central-1' } },
            enumerable: false,
        });
        expect(parseRegionFromError(realSdkError)).toBe('eu-central-1');
    });
});

// The same wordings as the server's WrongRegionTest: the two sides must read a refusal alike.
describe('regionMismatchFromError', () => {
    const refusal = (name: string | undefined, status: number, message: string, extra: object = {}) =>
        ({ name, Code: name, message, $metadata: { httpStatusCode: status }, ...extra });

    it('reads both regions from the message whatever the code (RunPod: a 401 AccessDenied)', () => {
        expect(regionMismatchFromError(refusal('AccessDenied', 401,
            "the authorization header is malformed; the region 'us-east-1' is wrong; expecting 'eu-cz-1'")))
            .toEqual({ signedRegion: 'us-east-1', expectedRegion: 'eu-cz-1' });
    });

    it('reads MinIO\'s wording, which names only the expected region', () => {
        expect(regionMismatchFromError(refusal('AuthorizationHeaderMalformed', 400,
            "The authorization header is malformed; the region is wrong; expecting 'eu-west-1'.")))
            .toEqual({ signedRegion: undefined, expectedRegion: 'eu-west-1' });
    });

    it('reads Oracle\'s unquoted wording', () => {
        expect(regionMismatchFromError(refusal('AuthorizationHeaderMalformed', 400,
            'the region eu-west-1 is wrong; expecting eu-frankfurt-1; X-Amz-Date = null')))
            .toEqual({ signedRegion: 'eu-west-1', expectedRegion: 'eu-frankfurt-1' });
    });

    it('reads quotes sent as entities', () => {
        expect(regionMismatchFromError(refusal('AccessDenied', 401,
            'the region &#39;us-east-1&#39; is wrong; expecting &#39;eu-cz-1&#39;')))
            .toEqual({ signedRegion: 'us-east-1', expectedRegion: 'eu-cz-1' });
    });

    it('refuses a region that is not a plain name, quoted or bare', () => {
        expect(regionMismatchFromError(refusal('AuthorizationHeaderMalformed', 400,
            "the region 'us-east-1' is wrong; expecting 'evil.example.com/x'"))).toBeUndefined();
        expect(regionMismatchFromError(refusal('AuthorizationHeaderMalformed', 400,
            'the region is wrong; expecting evil.example.com/x'))).toBeUndefined();
    });

    it('reads the Region element of a presigned URL\'s refusal (Swift s3api)', () => {
        expect(parseRegionFromError(refusal('AuthorizationQueryParametersError', 400,
            'Error parsing the X-Amz-Credential parameter', { Region: 'eu-002' }))).toBe('eu-002');
    });

    it('ignores the bucket-region header on any other refusal: AWS sends it on every answer', () => {
        const denied: any = refusal('AccessDenied', 403, 'Access Denied');
        Object.defineProperty(denied, '$response', { value: { headers: { 'x-amz-bucket-region': 'eu-west-2' } } });
        expect(regionMismatchFromError(denied)).toBeUndefined();
    });

    it('ignores the header of a HEAD\'s bodiless 400', () => {
        const head: any = refusal('BadRequest', 400, '');
        Object.defineProperty(head, '$response', { value: { headers: { 'x-amz-bucket-region': 'eu-central-1' } } });
        expect(regionMismatchFromError(head)).toBeUndefined();
    });

    it('is no mismatch when the region it asks for is the one it was signed for', () => {
        expect(regionMismatchFromError(refusal('AuthorizationHeaderMalformed', 400,
            "the region 'eu-cz-1' is wrong; expecting 'eu-cz-1'"))).toBeUndefined();
    });

    it('keeps a region\'s case', () => {
        expect(parseRegionFromError(refusal('AuthorizationHeaderMalformed', 400,
            "the region 'us-east-1' is wrong; expecting 'EU-Central-1'"))).toBe('EU-Central-1');
    });

    it('reads nothing from a status a region refusal is never sent with', () => {
        expect(regionMismatchFromError(refusal('NoSuchBucket', 404,
            "the region 'us-east-1' is wrong; expecting 'eu-cz-1'"))).toBeUndefined();
    });
});

describe('bucketRegionHeader', () => {
    it('reads the header off any failed response, a HEAD\'s bodiless 400 included', () => {
        const head: any = { name: 'BadRequest', $metadata: { httpStatusCode: 400 } };
        Object.defineProperty(head, '$response', { value: { headers: { 'x-amz-bucket-region': 'eu-central-1' } } });
        expect(bucketRegionHeader(head)).toBe('eu-central-1');
    });

    it('takes no header that is not a plain region name', () => {
        expect(bucketRegionHeader({ $response: { headers: { 'x-amz-bucket-region': 'evil.example.com' } } })).toBeUndefined();
        expect(bucketRegionHeader({ name: 'AccessDenied' })).toBeUndefined();
    });
});

describe('statedRegion', () => {
    it('reads AWS\'s empty and legacy answers', () => {
        expect(statedRegion('')).toBe('us-east-1');
        expect(statedRegion(undefined)).toBe('us-east-1');
        expect(statedRegion('US')).toBe('us-east-1');
        expect(statedRegion('EU')).toBe('eu-west-1');
        expect(statedRegion('eu-central-1')).toBe('eu-central-1');
    });

    it('keeps an answer\'s case, and takes none that is not a plain region name', () => {
        expect(statedRegion('WNAM')).toBe('WNAM');
        expect(statedRegion('evil.example.com')).toBeUndefined();
    });
});
