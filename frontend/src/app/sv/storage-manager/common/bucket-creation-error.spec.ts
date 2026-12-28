import { HttpErrorResponse } from '@angular/common/http';
import { bucketCreationMessage, isNameRefusal } from './bucket-creation-error';
import { ScopedConnectionCreateError } from '../service/dto/CreatedBucket';

describe('bucketCreationMessage', () => {
    const sdk = (name: string) => Object.assign(new Error('raw'), { name });
    const http = (status: number, s3ErrorCode?: string) => new HttpErrorResponse({ status, error: s3ErrorCode ? { status, s3ErrorCode } : null });

    it('reads the code off an SDK error on a device', () => {
        expect(bucketCreationMessage(sdk('BucketAlreadyExists'))).toContain('taken by another account');
        expect(bucketCreationMessage(sdk('BucketAlreadyOwnedByYou'))).toContain('already have');
        expect(bucketCreationMessage(sdk('IllegalLocationConstraintException'))).toContain('region');
    });

    it('reads the code off the backend\'s answer on web', () => {
        expect(bucketCreationMessage(http(409, 'BucketAlreadyExists'))).toContain('taken');
        expect(bucketCreationMessage(http(400, 'TooManyBuckets'))).toContain('limit');
        expect(bucketCreationMessage(http(403, 'AccessDenied'))).toContain('not allowed');
    });

    it('tells a refusal of the name from a refusal of the request', () => {
        expect(isNameRefusal(sdk('BucketAlreadyExists'))).toBe(true);
        expect(isNameRefusal(http(400, 'InvalidBucketName'))).toBe(true);
        expect(isNameRefusal(http(403, 'AccessDenied'))).toBe(false);
        expect(isNameRefusal(new Error('offline'))).toBe(false);
    });

    it('says a server without the endpoint cannot do it yet, and a missing connection is missing', () => {
        expect(bucketCreationMessage(http(405))).toBe('This server cannot create buckets yet.');
        expect(bucketCreationMessage(http(404))).toContain('could not be found');
    });

    it('reads a 404 the provider sent as its answer, not a missing connection', () => {
        const answered = new HttpErrorResponse({
            status: 404,
            error: { fieldErrors: [{ errorCode: 'NoSuchBucket' }], provider: { status: 404, message: 'The specified bucket does not exist' } },
        });
        expect(bucketCreationMessage(answered)).toBe('Could not create the bucket. It said: “The specified bucket does not exist” (NoSuchBucket · HTTP 404).');
    });


    it('names a scoped connection', () => {
        expect(bucketCreationMessage(new ScopedConnectionCreateError())).toContain('one bucket');
    });

    it('says a device could not reach the provider when the fetch never answered', () => {
        expect(bucketCreationMessage(Object.assign(new Error("Can't connect to host"), { name: 'HostNameError' })))
            .toContain('Could not reach the storage provider');
    });

    it('falls back to the error\'s own words, and never throws', () => {
        expect(bucketCreationMessage(new Error('socket hang up'))).toBe('Could not create the bucket: socket hang up');
        expect(bucketCreationMessage(undefined)).toBe('Could not create the bucket.');
        expect(bucketCreationMessage(http(500))).toBe('Could not create the bucket.');
    });
});
