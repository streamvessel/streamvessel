import { HttpErrorResponse } from '@angular/common/http';
import { answered, errorFacts, providerFailed, providerSaid } from './storage-error-facts';

describe('errorFacts', () => {

    it('reads the server\'s field error and the provider\'s answer it relays', () => {
        expect(errorFacts(new HttpErrorResponse({
            status: 422,
            error: { fieldErrors: [{ field: null, errorCode: 'InvalidArgument' }], provider: { status: 400, message: 'Invalid max-keys' } },
        }))).toEqual({
            code: 'InvalidArgument', field: null, status: 400, message: 'Invalid max-keys', responseStatus: 422,
            bucket: null,
        });
    });

    it('reads the server\'s own error as unanswered by the provider', () => {
        const facts = errorFacts(new HttpErrorResponse({ status: 404, error: { message: 'Not found' } }));
        expect(answered(facts)).toBe(false);
        expect(facts.responseStatus).toBe(404);
    });

    it('drops the server\'s placeholder code', () => {
        expect(errorFacts(new HttpErrorResponse({
            status: 422, error: { fieldErrors: [{ errorCode: 'StorageRejected' }], provider: { status: 400, message: null } },
        })).code).toBeNull();
    });

    it('reads a device SDK error\'s code, status and message', () => {
        expect(errorFacts({ name: 'InvalidArgument', message: 'Bad thing', $metadata: { httpStatusCode: 400 } })).toEqual({
            code: 'InvalidArgument', field: null, status: 400, message: 'Bad thing', responseStatus: 400,
            bucket: null,
        });
    });

    it('reads the bucket an SDK error names', () => {
        expect(errorFacts({ name: 'NoSuchBucket', BucketName: 'photos', $metadata: { httpStatusCode: 404 } }).bucket).toBe('photos');
    });

    it('drops the SDK\'s placeholders for a body-less answer', () => {
        const facts = errorFacts({ name: 'Unknown', message: 'UnknownError', $metadata: { httpStatusCode: 400 } });
        expect(facts.code).toBeNull();
        expect(facts.message).toBeNull();
    });

    // A client-side message, such as a fetch failure, is not the provider's and can carry the URL.
    it('never takes the message of an error the storage did not answer', () => {
        const facts = errorFacts(new TypeError('Failed to fetch https://bucket.example.com/Invoices/'));
        expect(answered(facts)).toBe(false);
        expect(facts.message).toBeNull();
    });
});

describe('providerSaid', () => {
    it('quotes the provider with its code and status, as one clause the caller ends', () => {
        expect(providerSaid({ code: 'InvalidArgument', status: 400, message: 'Invalid max-keys' }, 'Cloudflare R2'))
            .toBe('Cloudflare R2 said: “Invalid max-keys” (InvalidArgument · HTTP 400)');
        expect(providerSaid({ code: 'InternalError', status: 503, message: 'Oops.' }, 'It', 'answered'))
            .toBe('It answered: “Oops.” (InternalError · HTTP 503)');
    });

    it("names the status, and the provider's code if any, when it said nothing", () => {
        expect(providerSaid({ status: 400, message: null })).toBe('The storage answered HTTP 400 without saying why');
        expect(providerSaid({ status: 400, message: null }, 'IDrive e2')).toBe('IDrive e2 answered HTTP 400 without saying why');
        expect(providerSaid({ code: 'InvalidArgument', status: 400, message: null }))
            .toBe('The storage answered HTTP 400 without saying why (InvalidArgument)');
    });
});

describe('providerFailed', () => {
    it('quotes the failing provider where it said something, and always gives the next step', () => {
        expect(providerFailed({ code: 'InternalError', status: 503, message: 'Oops.' }, 'Wasabi'))
            .toBe('Wasabi answered: “Oops.” (InternalError · HTTP 503). Try again in a moment.');
        expect(providerFailed({ status: 500, message: null }, 'It')).toBe('It answered HTTP 500. Try again in a moment.');
    });
});
