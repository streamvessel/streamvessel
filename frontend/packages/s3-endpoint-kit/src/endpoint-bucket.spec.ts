import {
    detectBucketInEndpoint,
    inspectTestResponseForBucketScope,
    TestResponseEnvelope,
} from './endpoint-bucket';

describe('detectBucketInEndpoint', () => {
    describe('unknown providers', () => {
        it('returns null for ceph, self-hosted like minio', () => {
            expect(detectBucketInEndpoint('https://bucket.rgw.example.com', 'ceph')).toBeNull();
        });

        it('returns null for minio', () => {
            expect(detectBucketInEndpoint('https://bucket.minio.example.com', 'minio')).toBeNull();
        });
        it('returns null for other', () => {
            expect(detectBucketInEndpoint('https://bucket.s3.example.com', 'other')).toBeNull();
        });
    });

    describe('input parsing', () => {
        it('returns null for empty input', () => {
            expect(detectBucketInEndpoint('', 'aws')).toBeNull();
        });
        it('returns null for non-http(s) scheme', () => {
            expect(detectBucketInEndpoint('ftp://bucket.s3.amazonaws.com', 'aws')).toBeNull();
        });
        it('accepts schemeless input', () => {
            const r = detectBucketInEndpoint('bucket.s3.amazonaws.com', 'aws');
            expect(r).toEqual({ correctedEndpoint: 's3.amazonaws.com', extractedBucket: 'bucket', style: 'virtual' });
        });
    });

    describe('AWS', () => {
        it('detects bucket in virtual-hosted regional URL', () => {
            const r = detectBucketInEndpoint('https://mybucket.s3.us-east-1.amazonaws.com', 'aws');
            expect(r).toEqual({
                correctedEndpoint: 'https://s3.us-east-1.amazonaws.com',
                extractedBucket: 'mybucket',
                style: 'virtual',
            });
        });
        it('detects bucket in virtual-hosted global URL', () => {
            const r = detectBucketInEndpoint('https://mybucket.s3.amazonaws.com', 'aws');
            expect(r).toEqual({
                correctedEndpoint: 'https://s3.amazonaws.com',
                extractedBucket: 'mybucket',
                style: 'virtual',
            });
        });
        it('detects bucket in dualstack virtual-hosted URL', () => {
            const r = detectBucketInEndpoint('https://mybucket.s3.dualstack.us-east-1.amazonaws.com', 'aws');
            expect(r).toEqual({
                correctedEndpoint: 'https://s3.dualstack.us-east-1.amazonaws.com',
                extractedBucket: 'mybucket',
                style: 'virtual',
            });
        });
        it('returns null for canonical s3.amazonaws.com', () => {
            expect(detectBucketInEndpoint('https://s3.amazonaws.com', 'aws')).toBeNull();
        });
        it('returns null for canonical regional s3.<region>.amazonaws.com', () => {
            expect(detectBucketInEndpoint('https://s3.us-east-1.amazonaws.com', 'aws')).toBeNull();
        });
        it('returns null for canonical s3-fips.<region>.amazonaws.com', () => {
            expect(detectBucketInEndpoint('https://s3-fips.us-east-1.amazonaws.com', 'aws')).toBeNull();
        });
        it('detects bucket in s3-fips virtual-hosted URL', () => {
            const r = detectBucketInEndpoint('https://mybucket.s3-fips.us-east-1.amazonaws.com', 'aws');
            expect(r?.extractedBucket).toBe('mybucket');
            expect(r?.correctedEndpoint).toBe('https://s3-fips.us-east-1.amazonaws.com');
        });
        it('returns null for canonical s3.dualstack.<region>.amazonaws.com', () => {
            expect(detectBucketInEndpoint('https://s3.dualstack.us-east-1.amazonaws.com', 'aws')).toBeNull();
        });
        it('detects bucket in path-style AWS URL', () => {
            const r = detectBucketInEndpoint('https://s3.us-east-1.amazonaws.com/mybucket', 'aws');
            expect(r).toEqual({
                correctedEndpoint: 'https://s3.us-east-1.amazonaws.com',
                extractedBucket: 'mybucket',
                style: 'path',
            });
        });
        it('detects bucket in path-style with trailing slash', () => {
            const r = detectBucketInEndpoint('https://s3.us-east-1.amazonaws.com/mybucket/', 'aws');
            expect(r?.extractedBucket).toBe('mybucket');
        });
        it('detects bucket in path-style with deeper segments (drops the rest)', () => {
            const r = detectBucketInEndpoint('https://s3.us-east-1.amazonaws.com/mybucket/team/projectA', 'aws');
            expect(r?.extractedBucket).toBe('mybucket');
            expect(r?.correctedEndpoint).toBe('https://s3.us-east-1.amazonaws.com');
        });
        it('detects bucket in virtual-hosted URL that carries an object path', () => {
            // The S3 console's "Copy URL" yields exactly this shape.
            const r = detectBucketInEndpoint('https://mybucket.s3.us-east-1.amazonaws.com/team/projectA', 'aws');
            expect(r).toEqual({
                correctedEndpoint: 'https://s3.us-east-1.amazonaws.com',
                extractedBucket: 'mybucket',
                style: 'virtual',
            });
        });
        it('returns null for s3-website hosts (not an S3 API endpoint)', () => {
            expect(detectBucketInEndpoint('https://mybucket.s3-website.us-east-1.amazonaws.com', 'aws')).toBeNull();
        });
        it('returns null for a bare s3-website host', () => {
            expect(detectBucketInEndpoint('https://s3-website.us-east-1.amazonaws.com', 'aws')).toBeNull();
        });
        it('rejects invalid bucket-name shapes (uppercase)', () => {
            expect(detectBucketInEndpoint('https://MyBucket.s3.us-east-1.amazonaws.com', 'aws')).toBeNull();
        });
        it('rejects invalid bucket-name shapes (xn-- prefix)', () => {
            expect(detectBucketInEndpoint('https://xn--bucket.s3.us-east-1.amazonaws.com', 'aws')).toBeNull();
        });
        it('rejects invalid bucket-name shapes (too short)', () => {
            expect(detectBucketInEndpoint('https://ab.s3.us-east-1.amazonaws.com', 'aws')).toBeNull();
        });
        it('returns null for non-AWS host (provider=aws, host=other suffix)', () => {
            expect(detectBucketInEndpoint('https://bucket.s3.example.com', 'aws')).toBeNull();
        });
    });

    describe('DigitalOcean Spaces', () => {
        it('detects bucket in virtual-hosted URL with known region', () => {
            const r = detectBucketInEndpoint('https://mybucket.nyc3.digitaloceanspaces.com', 'do_spaces');
            expect(r).toEqual({
                correctedEndpoint: 'https://nyc3.digitaloceanspaces.com',
                extractedBucket: 'mybucket',
                style: 'virtual',
            });
        });
        it('returns null for canonical regional URL', () => {
            expect(detectBucketInEndpoint('https://nyc3.digitaloceanspaces.com', 'do_spaces')).toBeNull();
        });
        it('returns null for unknown region (conservative)', () => {
            expect(detectBucketInEndpoint('https://bucket.unknownregion.digitaloceanspaces.com', 'do_spaces')).toBeNull();
        });
        it('detects bucket in virtual-hosted URL that carries an object path', () => {
            const r = detectBucketInEndpoint('https://mybucket.nyc3.digitaloceanspaces.com/team/projectA', 'do_spaces');
            expect(r).toEqual({
                correctedEndpoint: 'https://nyc3.digitaloceanspaces.com',
                extractedBucket: 'mybucket',
                style: 'virtual',
            });
        });
        it('detects bucket in path-style URL', () => {
            const r = detectBucketInEndpoint('https://nyc3.digitaloceanspaces.com/mybucket', 'do_spaces');
            expect(r).toEqual({
                correctedEndpoint: 'https://nyc3.digitaloceanspaces.com',
                extractedBucket: 'mybucket',
                style: 'path',
            });
        });
    });

    describe('R2', () => {
        const account = 'abcdef0123456789abcdef0123456789'; // 32 hex
        it('detects bucket in virtual-hosted URL with valid account', () => {
            const r = detectBucketInEndpoint(`https://mybucket.${account}.r2.cloudflarestorage.com`, 'r2');
            expect(r).toEqual({
                correctedEndpoint: `https://${account}.r2.cloudflarestorage.com`,
                extractedBucket: 'mybucket',
                style: 'virtual',
            });
        });
        it('returns null for canonical account URL', () => {
            expect(detectBucketInEndpoint(`https://${account}.r2.cloudflarestorage.com`, 'r2')).toBeNull();
        });
        it('returns null when account label is not 32-hex', () => {
            expect(detectBucketInEndpoint('https://bucket.foo.r2.cloudflarestorage.com', 'r2')).toBeNull();
        });
        it('detects bucket in path-style URL', () => {
            const r = detectBucketInEndpoint(`https://${account}.r2.cloudflarestorage.com/mybucket`, 'r2');
            expect(r?.style).toBe('path');
            expect(r?.extractedBucket).toBe('mybucket');
        });
    });

    describe('B2', () => {
        it('detects bucket in virtual-hosted URL', () => {
            const r = detectBucketInEndpoint('https://mybucket.s3.us-west-001.backblazeb2.com', 'b2');
            expect(r).toEqual({
                correctedEndpoint: 'https://s3.us-west-001.backblazeb2.com',
                extractedBucket: 'mybucket',
                style: 'virtual',
            });
        });
        it('returns null for canonical URL', () => {
            expect(detectBucketInEndpoint('https://s3.us-west-001.backblazeb2.com', 'b2')).toBeNull();
        });
        it('detects bucket in path-style URL', () => {
            const r = detectBucketInEndpoint('https://s3.us-west-001.backblazeb2.com/mybucket', 'b2');
            expect(r?.style).toBe('path');
        });
    });

    describe('Wasabi', () => {
        it('detects bucket in virtual-hosted URL (regional)', () => {
            const r = detectBucketInEndpoint('https://mybucket.s3.us-east-1.wasabisys.com', 'wasabi');
            expect(r).toEqual({
                correctedEndpoint: 'https://s3.us-east-1.wasabisys.com',
                extractedBucket: 'mybucket',
                style: 'virtual',
            });
        });
        it('detects bucket in virtual-hosted URL (global)', () => {
            const r = detectBucketInEndpoint('https://mybucket.s3.wasabisys.com', 'wasabi');
            expect(r).toEqual({
                correctedEndpoint: 'https://s3.wasabisys.com',
                extractedBucket: 'mybucket',
                style: 'virtual',
            });
        });
        it('returns null for canonical URL', () => {
            expect(detectBucketInEndpoint('https://s3.wasabisys.com', 'wasabi')).toBeNull();
            expect(detectBucketInEndpoint('https://s3.us-east-1.wasabisys.com', 'wasabi')).toBeNull();
        });
    });
});

describe('inspectTestResponseForBucketScope', () => {
    const awsRegionEndpoint = 'https://mybucket.s3.us-east-1.amazonaws.com';
    const doVirtualEndpoint = 'https://mybucket.nyc3.digitaloceanspaces.com';

    function envelope(partial: Partial<TestResponseEnvelope> = {}): TestResponseEnvelope {
        return { headers: {}, ...partial };
    }

    it('fires when x-amz-bucket-region header is present', () => {
        const r = inspectTestResponseForBucketScope(
            envelope({ headers: { 'x-amz-bucket-region': 'us-east-1' } }),
            awsRegionEndpoint,
            'aws',
        );
        expect(r).toEqual({
            correctedEndpoint: 'https://s3.us-east-1.amazonaws.com',
            extractedBucket: 'mybucket',
            style: 'virtual',
        });
    });

    it('fires when error code + bucket-shaped Resource path are present', () => {
        const r = inspectTestResponseForBucketScope(
            envelope({ errorCode: 'NoSuchBucket', errorResource: '/mybucket/' }),
            doVirtualEndpoint,
            'do_spaces',
        );
        expect(r?.extractedBucket).toBe('mybucket');
        expect(r?.style).toBe('virtual');
    });

    it('fires on PermanentRedirect with bucket Resource', () => {
        const r = inspectTestResponseForBucketScope(
            envelope({ errorCode: 'PermanentRedirect', errorResource: '/mybucket' }),
            doVirtualEndpoint,
            'do_spaces',
        );
        expect(r).not.toBeNull();
    });

    it('does not fire on a clean ListAllMyBuckets response (no header)', () => {
        const r = inspectTestResponseForBucketScope(
            envelope(),
            'https://s3.us-east-1.amazonaws.com',
            'aws',
        );
        expect(r).toBeNull();
    });

    it('does not fire when error code is unrelated (SignatureDoesNotMatch)', () => {
        const r = inspectTestResponseForBucketScope(
            envelope({ errorCode: 'SignatureDoesNotMatch', errorResource: '/mybucket/' }),
            doVirtualEndpoint,
            'do_spaces',
        );
        expect(r).toBeNull();
    });

    it('returns null when pattern detection cannot build a candidate (custom-provider edge)', () => {
        const r = inspectTestResponseForBucketScope(
            envelope({ headers: { 'x-amz-bucket-region': 'auto' } }),
            'https://minio.example.com',
            'minio',
        );
        expect(r).toBeNull();
    });

    it('does not fire when errorResource is just the root slash', () => {
        const r = inspectTestResponseForBucketScope(
            envelope({ errorCode: 'AccessDenied', errorResource: '/' }),
            'https://s3.us-east-1.amazonaws.com',
            'aws',
        );
        expect(r).toBeNull();
    });
});
