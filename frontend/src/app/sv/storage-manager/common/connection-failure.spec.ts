import { HttpErrorResponse } from '@angular/common/http';
import { FormControl, FormGroup } from '@angular/forms';
import { describeTestFailure, reportTestFailure, TestFailure, wordedForField } from './connection-failure';
import { errorFacts } from './storage-error-facts';
import { errorTranslations } from '../../common/components/validation-error/error-translations';

describe('describeTestFailure', () => {

    const backend = (errorCode: string | null, provider?: {
        status: number;
        message: string | null;
    }, field: string | null = null) => errorFacts(new HttpErrorResponse({
        status: 422,
        error: { fieldErrors: errorCode ? [{ field, errorCode }] : [], provider },
    }));
    const sdk = (name: string, message: string, status?: number, extra: object = {}) => errorFacts({ name, message, $metadata: status ? { httpStatusCode: status } : {}, ...extra });

    describe('wordedForField', () => {
        it('words an STS refusal by the role rule, as the test does', () => {
            expect(wordedForField({ field: 'roleArn', errorCode: 'InvalidRoleArn' }, 'aws'))
                .toEqual({ field: 'roleArn', errorCode: 'InvalidRoleArn', message: errorTranslations.RoleArnRejected });
            expect(wordedForField({ field: 'roleArn', errorCode: 'InvalidRoleArn' }, 'required'))
                .toEqual({ field: 'roleArn', errorCode: 'RoleArnRejected' });
            expect(wordedForField({ field: 'roleArn', errorCode: 'AssumeRoleDenied' }, 'required')!.message)
                .toContain('policy on the cluster');
        });

        it('marks no field on MinIO, where there is no role to blame', () => {
            expect(wordedForField({ field: 'roleArn', errorCode: 'AssumeRoleDenied' }, 'optional')).toBeNull();
        });

        it('leaves a role refusal as sent where no rule is given, and words the STS endpoint', () => {
            expect(wordedForField({ field: 'roleArn', errorCode: 'AssumeRoleDenied' }))
                .toEqual({ field: 'roleArn', errorCode: 'AssumeRoleDenied' });
            expect(wordedForField({ field: 'stsEndpoint', errorCode: 'UnknownHost' })!.message).toContain('STS endpoint');
        });
    });

    describe('an STS refusal of the role', () => {
        const refused = (code: string, message: string | null = null) => backend(code, message ? { status: 403, message } : undefined, 'roleArn');

        it('on AWS: our words on the field, STS\'s own after them in the banner', () => {
            const result = describeTestFailure(refused('AssumeRoleDenied', 'not authorized'), 'aws', null, 'aws');
            expect(result.fieldError).toEqual({ field: 'roleArn', errorCode: 'AssumeRoleDenied' });
            expect(result.text).toBe(`${errorTranslations.AssumeRoleDenied}. STS said: “not authorized” (HTTP 403).`);
            expect(result.keepText).toBe(true);
        });

        it('quotes nothing, and keeps the banner short, when STS gave no message', () => {
            const result = describeTestFailure(refused('AssumeRoleDenied'), 'aws', null, 'aws');
            expect(result.text).toBe(errorTranslations.AssumeRoleDenied);
            expect(result.keepText).toBeUndefined();
        });

        it('on MinIO: marks no field, since a blank Role ARN is right there', () => {
            const result = describeTestFailure(refused('AssumeRoleDenied'), 'minio', null, 'optional');
            expect(result.fieldError).toBeNull();
            expect(result.text).toContain('refused to issue temporary credentials');
        });

        it('on Ceph: points at the policy on the cluster', () => {
            const result = describeTestFailure(refused('AssumeRoleDenied'), 'ceph', null, 'required');
            expect(result.fieldError.message).toContain('policy on the cluster');
        });

        it('never asks for the full ARN: on AWS the form checked its shape, off AWS the example is wrong', () => {
            const aws = describeTestFailure(refused('InvalidRoleArn'), 'aws', null, 'aws');
            expect(aws.fieldError).toEqual({ field: 'roleArn', errorCode: 'InvalidRoleArn', message: errorTranslations.RoleArnRejected });
            const ceph = describeTestFailure(refused('InvalidRoleArn'), 'ceph', null, 'required');
            expect(ceph.fieldError).toEqual({ field: 'roleArn', errorCode: 'RoleArnRejected' });
        });

        it('is left alone without a rule, as on the device form', () => {
            const result = describeTestFailure(refused('InvalidRoleArn', 'bad'), 'aws');
            expect(result.fieldError).toEqual({ field: 'roleArn', errorCode: 'InvalidRoleArn' });
            expect(result.keepText).toBeUndefined();
        });
    });

    it("explains R2's wrong-length key and points at the access key field", () => {
        const result = describeTestFailure(backend('InvalidArgument', { status: 400, message: 'Credential access key has length 64, should be 32' }), 'r2');
        expect(result.text).toContain('pasted into the wrong field');
        expect(result.fieldError).toEqual({ field: 'accessKey', errorCode: 'MalformedAccessKey' });
    });

    it('reads a rejected key the same from both forms', () => {
        const cloud = describeTestFailure(backend('InvalidAccessKeyId', { status: 403, message: 'No such key' }, 'accessKey'), 'aws');
        const device = describeTestFailure(sdk('InvalidClientTokenId', 'The security token is invalid', 403), 'aws');
        expect(device).toEqual(cloud);
        expect(cloud).toEqual({ text: 'Access key is invalid', fieldError: { field: 'accessKey', errorCode: 'InvalidAccessKeyId' } });
    });

    describe('a bucket that is not there', () => {
        it('names the bucket the user typed, under the field too', () => {
            const result = describeTestFailure(sdk('NoSuchBucket', 'The specified bucket does not exist', 404), 'aws', 'photos');
            expect(result.text).toBe('No bucket named “photos” on this account. Check the spelling.');
            expect(result.fieldError).toEqual({ field: 'bucketPath', errorCode: 'NoSuchBucket', message: result.text });
        });

        it('names the bucket the error names when none was typed', () => {
            const facts = sdk('NoSuchBucket', 'The specified bucket does not exist', 404, { BucketName: 'logs' });
            expect(describeTestFailure(facts, 'aws').text).toBe('No bucket named “logs” on this account. Check the spelling.');
        });

        it('falls back to "with this name" when no name is known', () => {
            expect(describeTestFailure(backend('NoSuchBucket', { status: 404, message: null }, 'bucket'), 'aws').text)
                .toBe('No bucket with this name on this account. Check the spelling.');
        });
    });

    it('does not claim a bucket is missing when the keys were refused before any bucket was typed', () => {
        expect(describeTestFailure(sdk('AccessDenied', 'Access Denied', 403), 'r2').text)
            .toBe('These keys were refused when listing buckets.');
        expect(describeTestFailure(sdk('AccessDenied', 'Access Denied', 403), 'r2', 'photos').text)
            .toBe('The bucket with this name does not exist, or you do not have access to it');
    });

    it('puts the same words under the field as in the banner when the context changes them', () => {
        const onPath = describeTestFailure(backend('AccessDenied', { status: 403, message: 'Access Denied' }, 'bucketPath'), 'r2');
        expect(onPath.fieldError).toEqual({
            field: 'bucketPath', errorCode: 'AccessDenied', message: 'These keys were refused when listing buckets.',
        });
    });

    it('quotes the provider for a refusal with no wording of its own', () => {
        expect(describeTestFailure(backend('InvalidArgument', { status: 400, message: 'Invalid max-keys' }), 'r2').text)
            .toBe('Cloudflare R2 refused the test. It said: “Invalid max-keys” (InvalidArgument · HTTP 400).');
    });

    it("names the provider and the next step when it refused without a reason, never the server's placeholder", () => {
        expect(describeTestFailure(backend('StorageRejected', { status: 400, message: null }), 'aws').text)
            .toBe('AWS answered HTTP 400 without saying why. Check the endpoint and region, then test again.');
        expect(describeTestFailure(backend('InvalidArgument', { status: 400, message: null }), 'other').text)
            .toBe('The storage answered HTTP 400 without saying why (InvalidArgument). Check the endpoint and region, then test again.');
    });

    it('does not call a provider failure a refusal', () => {
        expect(describeTestFailure(backend('StorageRejected', { status: 503, message: 'Server not initialized' }), 'minio').text)
            .toBe('MinIO had a problem answering the test. It answered: “Server not initialized” (HTTP 503). Try again in a moment.');
        expect(describeTestFailure(backend(null, { status: 503, message: null }), 'other').text)
            .toBe('The storage had a problem answering the test. It answered HTTP 503. Try again in a moment.');
    });

    // On the AWS form the endpoint is empty, and an error on it would block Test.
    it('marks no field when the storage was never reached, only when its address did not resolve', () => {
        expect(describeTestFailure(backend('StorageUnreachable'), 'aws')).toEqual({
            text: "Couldn't reach the storage. Check the address and that the service is up.", fieldError: null,
        });
        const tls = describeTestFailure(backend('StorageTlsFailed'), 'aws');
        expect(tls.fieldError).toBeNull();
        expect(tls.text).toContain('certificate was not accepted');
        expect(describeTestFailure(backend('UnknownHost'), 'minio').fieldError).toEqual({ field: 'serviceEndpoint', errorCode: 'UnknownHost' });
    });

    it('has nothing to say about an error the storage never answered and nobody named', () => {
        expect(describeTestFailure(sdk('CredentialsProviderError', 'Could not load credentials'), 'aws').text).toBeNull();
    });
});

describe('reportTestFailure', () => {
    const form = () => new FormGroup({ accessKey: new FormControl('k'), bucketPath: new FormControl('') });
    const always = () => true;

    it('marks the field and keeps the banner short when the field explains the failure', () => {
        const f = form();
        const failure: TestFailure = { text: "This doesn't look like an access key.", fieldError: { field: 'accessKey', errorCode: 'MalformedAccessKey' } };
        const report = reportTestFailure(f, failure, always);
        expect(f.controls.accessKey.hasError('MalformedAccessKey')).toBe(true);
        expect(report.banner).toBe('check the access key');
        expect(Object.keys(report)).toEqual(['banner']);
    });

    it('keeps the full text, and marks nothing, where the field is not on the form or not shown', () => {
        const f = form();
        expect(reportTestFailure(f, { text: 'No bucket', fieldError: { field: 'bucket', errorCode: 'NoSuchBucket' } }, always).banner)
            .toBe('No bucket');
        const onPath: TestFailure = { text: 'No bucket', fieldError: { field: 'bucketPath', errorCode: 'NoSuchBucket' } };
        expect(reportTestFailure(f, onPath, field => field !== 'bucketPath').banner).toBe('No bucket');
        expect(f.controls.bucketPath.errors).toBeNull();
    });

    it('keeps the sentence for a refused bucket listing, and for text that says more than the field', () => {
        for (const errorCode of ['ListBucketsDenied', 'AccessDenied']) {
            const failure: TestFailure = { text: 'These keys were refused when listing buckets.', fieldError: { field: 'bucketPath', errorCode } };
            expect(reportTestFailure(form(), failure, always).banner, errorCode).toBe('These keys were refused when listing buckets.');
        }
        const region: TestFailure = { text: 'The storage asks for eu-west-1.', fieldError: { field: 'accessKey', errorCode: 'X' }, keepText: true };
        expect(reportTestFailure(form(), region, always).banner).toBe('The storage asks for eu-west-1.');
    });
});
