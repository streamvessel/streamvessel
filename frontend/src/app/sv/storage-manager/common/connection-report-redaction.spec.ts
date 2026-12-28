import { classifyCharset, keyFingerprint, maskRoleArn, redactConnection, scrubText, secretShape, serializeError, } from './connection-report-redaction';
import { connectionToOrigins } from './connection-origins';
import { detectBucketInEndpoint } from '@stream-vessel/s3-endpoint-kit';

describe('shape metrics', () => {

    it('classifies charsets, first match wins', () => {
        expect(classifyCharset('AKIA1234')).toBe('upper-alnum');
        expect(classifyCharset('abcd1234')).toBe('lower-alnum');
        expect(classifyCharset('AbCd1234')).toBe('mixed-alnum');
        expect(classifyCharset('a+b/c=d_')).toBe('base64ish');
        expect(classifyCharset('has"quote')).toBe('other');
    });

    it('fingerprints an access key without carrying it', () => {
        expect(keyFingerprint('AKIAIOSFODNN7EXAMPLE')).toEqual({
            prefix: 'AKIA', length: 20, charset: 'upper-alnum', hasWhitespace: false,
        });
    });

    // 39 instead of 40 is the whole point: a truncated paste is invisible in every
    // error message the user will ever see.
    it('reports a truncated secret by length, never by value', () => {
        const shape = secretShape('wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKE');
        expect(shape.length).toBe(39);
        expect(JSON.stringify(shape)).not.toContain('wJalr');
    });

    it('flags whitespace, newlines and URL encoding in a secret', () => {
        expect(secretShape(' abc ').hasWhitespace).toBe(true);
        expect(secretShape('ab\ncd').hasNewline).toBe(true);
        expect(secretShape('ab%2Fcd').looksUrlEncoded).toBe(true);
    });

    it('returns null for empty keys rather than a zero-length shape', () => {
        expect(keyFingerprint('')).toBeNull();
        expect(secretShape('')).toBeNull();
    });

    it('masks the AWS account id in a role ARN, keeping the role name', () => {
        expect(maskRoleArn('arn:aws:iam::123456789012:role/StreamVessel'))
            .toBe('arn:aws:iam::************:role/StreamVessel');
    });

    it('leaves an ARN of an unexpected shape intact', () => {
        expect(maskRoleArn('not-an-arn')).toBe('not-an-arn');
        expect(maskRoleArn('')).toBeNull();
    });

    // Typos are this feature's input distribution, and a ^ anchor ships the account
    // number verbatim for every one of them.
    it('masks the account id in a non-canonical ARN, not only at position 0', () => {
        expect(maskRoleArn(' arn:aws:iam::123456789012:role/SV'))
            .toBe(' arn:aws:iam::************:role/SV');
        expect(maskRoleArn('use arn:aws:iam::123456789012:role/SV please'))
            .not.toContain('123456789012');
        expect(maskRoleArn('arn:aws-cn:iam::123456789012:role/SV'))
            .toBe('arn:aws-cn:iam::************:role/SV');
    });
});

describe('scrubText', () => {

    const creds = { secretKey: 'S3cretV4lue!!x', externalId: 'ext-shared-secret', accessKey: 'AKIAIOSFODNN7EXAMPLE' };

    it('replaces the secret and external id wherever they appear', () => {
        const out = scrubText(`secret=${creds.secretKey} ext=${creds.externalId}`, creds);
        expect(out).not.toContain(creds.secretKey);
        expect(out).not.toContain(creds.externalId);
        expect(out).toContain('[redacted]');
    });

    // The access key reaches the body via <AWSAccessKeyId>, NOT via StringToSign —
    // that carries only the algorithm, timestamp, credential scope and a hash.
    it('rewrites a full access key in an AWSAccessKeyId element to the fingerprint form', () => {
        const body = `<Error><Code>SignatureDoesNotMatch</Code><AWSAccessKeyId>${creds.accessKey}</AWSAccessKeyId></Error>`;
        const out = scrubText(body, creds);
        expect(out).not.toContain(creds.accessKey);
        expect(out).toContain('AKIA…[20 chars]');
    });

    // Runs on the raw string, before serialization: inside JSON.stringify output the
    // newline is the two characters \ and n, and this ^ anchor would match nothing.
    it('redacts an x-amz-security-token line whose value it was never given', () => {
        const canonical = 'GET\n/\n\nhost:s3.example.com\nx-amz-security-token:FwoGZXIvYXdzEJr//////z\n\nhost;x-amz-security-token';
        const out = scrubText(canonical, creds);
        expect(out).not.toContain('FwoGZXIvYXdzEJr');
        expect(out).toContain('x-amz-security-token:[redacted]');
        expect(out).toContain('host:s3.example.com');
    });

    it('redacts URL userinfo so a pasted https://KEY:SECRET@host cannot ship', () => {
        expect(scrubText('https://AKIAX:topsecret@s3.example.com', creds))
            .toBe('https://[redacted]@s3.example.com');
    });

    it('redacts presigned signature and credential query parameters', () => {
        const url = 'https://h/o?X-Amz-Credential=AKIA%2F20260818&X-Amz-Signature=deadbeef&x=1';
        const out = scrubText(url, creds);
        expect(out).not.toContain('deadbeef');
        expect(out).toContain('x=1');
    });

    it('handles a secret containing regex metacharacters', () => {
        const out = scrubText('boom a+b(c)*x here', { ...creds, secretKey: 'a+b(c)*x' });
        expect(out).toBe('boom [redacted] here');
    });

    // externalId defaults to '' for every non-assume-role user, and both keys are ''
    // in invalid-form attempts. Replacing occurrences of '' is degenerate.
    it('skips empty values instead of corrupting the text', () => {
        const text = 'endpoint s3.example.com bucket root-data';
        expect(scrubText(text, { secretKey: '', externalId: '', accessKey: '' })).toBe(text);
    });

    // externalId reaches STS and comes back in error text, so a short one is a
    // credential and not an identifier fragment.
    it('redacts a short secret and a short external id', () => {
        expect(scrubText('id=short here', { externalId: 'short' })).toBe('id=[redacted] here');
        expect(scrubText('key=abc here', { secretKey: 'abc' })).toBe('key=[redacted] here');
    });

    // The access key id is published as prefix + length, and the prefix is its first four
    // characters — a short one is therefore already disclosed in full, so rewriting its
    // occurrences corrupts the diagnostic and protects nothing.
    it('leaves a short access key alone while still redacting a short secret', () => {
        expect(scrubText('the key is wrong', { accessKey: 'key' })).toBe('the key is wrong');
        expect(scrubText('the key is wrong', { accessKey: 'key', secretKey: 'wrong' }))
            .toBe('the key is [redacted]');
        expect(scrubText('id ROOTKEY here', { accessKey: 'ROOTKEY' })).toBe('id ROOTKEY here');
        expect(scrubText('id ROOTKEYS here', { accessKey: 'ROOTKEYS' })).toBe('id ROOT…[8 chars] here');
    });
});

describe('redactConnection', () => {

    const form = {
        provider: 'aws', connectionName: 'n', serviceEndpoint: 's3.example.com', secureTransfer: true,
        pathStyle: false, region: 'eu-central-1', bucketList: '', bucketPath: 'photos/2026/',
        assumeRole: true, roleArn: 'arn:aws:iam::123456789012:role/SV', externalId: 'shhh', stsEndpoint: '',
        accessKey: 'AKIAIOSFODNN7EXAMPLE', secretKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    };

    const ctx = { mode: 'create' as const, formValid: true, invalidControls: [], hostOrigins: [], hostGranted: true, endpointBucketDetection: null };

    it('never carries the secret key or external id', () => {
        const json = JSON.stringify(redactConnection(form, ctx));
        expect(json).not.toContain('wJalrXUtnFEMI');
        expect(json).not.toContain('shhh');
        expect(json).toContain('"hasExternalId":true');
    });

    // buildServiceUrl THROWS on an explicit bad protocol, and this typo is exactly what
    // the feature exists to capture — so redaction must survive it, not propagate it.
    it('keeps the endpoint verbatim and survives a protocol typo', () => {
        const out = redactConnection({ ...form, serviceEndpoint: 'https:://typo.example.com' }, ctx);
        expect(out.serviceEndpoint).toBe('https:://typo.example.com');
        expect(out.resolvedUrl).toBe('');
        expect(out.bucketPath).toBe('photos/2026/');
    });

    it('redacts userinfo credentials pasted into the endpoint', () => {
        const out = redactConnection({ ...form, serviceEndpoint: 'https://AKIAX:topsecret@s3.example.com' }, ctx);
        expect(out.serviceEndpoint).toBe('https://[redacted]@s3.example.com');
    });

    it('masks the account id in the role ARN', () => {
        expect(redactConnection(form, ctx).roleArn).toBe('arn:aws:iam::************:role/SV');
    });

    // The kit's splitHostPort has no userinfo handling, so `https://SECRET@host` parses
    // to host === 'SECRET@host' and the match pattern carries the entire secret.
    it('scrubs a secret the endpoint parser folded into hostOrigins', () => {
        const endpoint = `https://${form.secretKey}@s3.example.com`;
        const origins = connectionToOrigins({ serviceEndpoint: endpoint } as any);
        expect(origins.join(' ')).toContain(form.secretKey);

        const out = redactConnection({ ...form, serviceEndpoint: endpoint }, { ...ctx, hostOrigins: origins });
        expect(JSON.stringify(out.hostOrigins)).not.toContain(form.secretKey);
    });

    // `https://KEY:SECRET@host` parses to host === 'KEY', so the match pattern is the
    // access key id on its own.
    it('scrubs an access key the endpoint parser folded into hostOrigins', () => {
        const endpoint = `https://${form.accessKey}:${form.secretKey}@s3.example.com`;
        const origins = connectionToOrigins({ serviceEndpoint: endpoint } as any);
        expect(origins.join(' ')).toContain(form.accessKey);

        const out = redactConnection({ ...form, serviceEndpoint: endpoint }, { ...ctx, hostOrigins: origins });
        expect(JSON.stringify(out.hostOrigins)).not.toContain(form.accessKey);
    });

    it('scrubs credentials pasted into the STS endpoint', () => {
        const out = redactConnection({ ...form, stsEndpoint: 'https://AKIAX:topsecret@sts.example.com' }, ctx);
        expect(out.stsEndpoint).toBe('https://[redacted]@sts.example.com');
    });

    // Both of its strings are derived from the endpoint, which IS scrubbed — so a
    // credential-shaped path segment shipped verbatim beside a redacted endpoint.
    it('scrubs the detection lifted out of the endpoint', () => {
        const secretKey = 'topsecret';
        const endpoint = `https://nyc3.digitaloceanspaces.com/${secretKey}`;
        const detection = detectBucketInEndpoint(endpoint, 'do_spaces');
        expect(detection.extractedBucket).toBe(secretKey);

        const out = redactConnection({ ...form, secretKey, serviceEndpoint: endpoint }, { ...ctx, endpointBucketDetection: detection });

        expect(out.serviceEndpoint).not.toContain(secretKey);
        expect(JSON.stringify(out.endpointBucketDetection)).not.toContain(secretKey);
        expect(out.endpointBucketDetection.style).toBe('path');
    });

    it('scrubs every free-text connection field, not only the service endpoint', () => {
        const out = redactConnection({
            ...form,
            region: `eu-${form.secretKey}`,
            bucketPath: `photos/${form.secretKey}/`,
            bucketList: `a,${form.externalId}`,
            roleArn: `arn:aws:iam::123456789012:role/${form.secretKey}`,
        }, ctx);

        const json = JSON.stringify(out);
        expect(json).not.toContain(form.secretKey);
        expect(json).not.toContain(form.externalId);
        expect(out.roleArn).toBe('arn:aws:iam::************:role/[redacted]');
    });
});

describe('serializeError', () => {

    const creds = { secretKey: 'S3cretV4lue!!x', externalId: '', accessKey: 'AKIAIOSFODNN7EXAMPLE' };

    it('keeps SDK detail a support engineer needs', () => {
        const err: any = new Error('The request signature we calculated does not match');
        err.name = 'SignatureDoesNotMatch';
        err.phase = 'head-bucket';
        err.$metadata = { httpStatusCode: 403, requestId: 'REQ1', extendedRequestId: 'EXT1', attempts: 1 };
        err.$response = { statusCode: 403, headers: { 'x-amz-request-id': 'REQ1', 'x-amz-security-token': 'LEAK' } };

        const out = serializeError(err, creds);
        expect(out.name).toBe('SignatureDoesNotMatch');
        expect(out.phase).toBe('head-bucket');
        expect(JSON.stringify(out)).toContain('REQ1');
    });

    it('drops credential-shaped keys and non-allowlisted headers', () => {
        const err: any = new Error('x');
        err.sessionToken = 'SHOULD-NOT-SHIP';
        err.$response = { headers: { 'x-amz-request-id': 'keep', 'x-amz-security-token': 'drop', 'set-cookie': 'drop' } };

        const json = JSON.stringify(serializeError(err, creds));
        expect(json).not.toContain('SHOULD-NOT-SHIP');
        expect(json).not.toContain('drop');
        expect(json).toContain('keep');
    });

    it('scrubs the secret out of the message and body', () => {
        const err: any = new Error(`failed with ${creds.secretKey}`);
        err.$response = { body: `<StringToSign>${creds.secretKey}</StringToSign>` };
        const json = JSON.stringify(serializeError(err, creds));
        expect(json).not.toContain(creds.secretKey);
    });

    // A sentinel a scrub-after-serialize implementation would silently pass.
    it('scrubs a secret containing a quote, a backslash and a newline', () => {
        const nasty = 'a"b\\c\nd-secret-1';
        const err: any = new Error(`boom ${nasty} end`);
        const json = JSON.stringify(serializeError(err, { secretKey: nasty }));
        expect(json).not.toContain('a\\"b');
        expect(json).toContain('[redacted]');
    });

    it('truncates a huge body and says so', () => {
        const err: any = new Error('x');
        err.$response = { body: 'z'.repeat(9000) };
        const out = serializeError(err, creds);
        expect(out.responseBody.length).toBeLessThan(4200);
        expect(out.responseBody).toContain('…[truncated]');
    });

    it('survives a cyclic error object', () => {
        const err: any = new Error('cycle');
        err.self = err;
        expect(() => JSON.stringify(serializeError(err, creds))).not.toThrow();
    });

    // Object.keys on a primitive indexes it, so fields became {0:'s',1:'o',…} — the
    // throwable reconstructable character by character.
    it('does not index a thrown string into fields', () => {
        const out = serializeError(`boom ${creds.secretKey} boom` as any, creds);
        expect(out.fields).toEqual({});
        expect(out.name).toBe('string');
        expect(out.message).toBe('boom [redacted] boom');
    });

    // Hex-encoded copies of CanonicalRequest / StringToSign: the line-anchored
    // x-amz-security-token rule cannot match them, so the key must be dropped.
    it('drops the hex-encoded canonical request and string to sign', () => {
        const err: any = new Error('SignatureDoesNotMatch');
        err.CanonicalRequest = 'GET\n/\n\nx-amz-security-token:FwoGZXIvYXdz\n';
        err.CanonicalRequestBytes = '78 2d 61 6d 7a 2d 73 65 63 75 72 69 74 79';
        err.StringToSignBytes = '41 57 53 34 2d 48 4d 41 43';

        const json = JSON.stringify(serializeError(err, creds));
        expect(json).not.toContain('CanonicalRequestBytes');
        expect(json).not.toContain('StringToSignBytes');
        expect(json).not.toContain('78 2d 61 6d');
    });

    it('survives a self-referential cause', () => {
        const err: any = new Error('cycle');
        err.cause = err;
        expect(() => serializeError(err, creds)).not.toThrow();
    });

    it('survives a cyclic probe.headBucket', () => {
        const err: any = new Error('outer');
        const head: any = new Error('inner');
        head.probe = { headBucket: err };
        err.probe = { headBucket: head };
        expect(() => serializeError(err, creds)).not.toThrow();
    });

    it('caps a long cause chain rather than following it to the end', () => {
        let root: any = new Error('level-0');
        for (let i = 1; i < 20; i++) {
            const next: any = new Error(`level-${i}`);
            next.cause = root;
            root = next;
        }
        const json = JSON.stringify(serializeError(root, creds));
        expect(json).toContain('level-19');
        expect(json).not.toContain('level-0');
    });

    // The name is promoted to the top level and handed to GA4 as error_name, so an SDK
    // that folds the credential into it leaks to a third party as well as to the payload.
    it('scrubs the promoted error name', () => {
        const err: any = new Error('boom');
        err.name = `InvalidToken-${creds.secretKey}`;

        const out = serializeError(err, creds);

        expect(out.name).not.toContain(creds.secretKey);
        expect(out.name).toContain('[redacted]');
    });

    it('truncates an oversized error name as it truncates the message', () => {
        const err: any = new Error('boom');
        err.name = 'N'.repeat(3000);
        expect(serializeError(err, creds).name.length).toBe(1000);
    });

    it('scrubs the name where a cycle stops the walk', () => {
        const err: any = new Error('cycle');
        err.name = `Cycle-${creds.secretKey}`;
        err.cause = err;

        expect(JSON.stringify(serializeError(err, creds))).not.toContain(creds.secretKey);
    });

    // Without the exclusion the advisory HeadBucket error is emitted twice.
    it('serializes probe.headBucket exactly once', () => {
        const head: any = new Error('denied');
        head.name = 'AccessDenied';
        const err: any = new Error('list failed');
        err.probe = { headBucket: head };
        const json = JSON.stringify(serializeError(err, creds));
        expect(json.split('"AccessDenied"').length - 1).toBe(1);
    });
});
