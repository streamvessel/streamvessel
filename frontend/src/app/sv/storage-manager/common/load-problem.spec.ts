import { HttpErrorResponse } from '@angular/common/http';
import { HostGrantDeniedError } from '../../../service/client-token';
import { userFacing } from '../../../service/user-facing-error';
import { BrowserReadBlocked } from './cors-remedy/browser-read-blocked';
import { describeLoadError, editingFixes, isFederatedCause, loadProblemToast, regionAdvice, retryable } from './load-problem';
import { setProviderName } from '../../../service/server-config/provider-name';

describe('describeLoadError', () => {
    it('reads a fetch that got no answer as the network', () => {
        expect(describeLoadError(new TypeError('Failed to fetch')).cause).toBe('network');
        expect(describeLoadError({ name: 'HostNameError' }).cause).toBe('network');
        expect(describeLoadError(new HttpErrorResponse({ status: 0 })).cause).toBe('network');
    });

    it('reads a refusal as denied', () => {
        expect(describeLoadError({ name: 'AccessDenied' }).cause).toBe('denied');
        expect(describeLoadError({ name: 'Unknown', $metadata: { httpStatusCode: 403 } }).cause).toBe('denied');
        expect(describeLoadError(new HttpErrorResponse({ status: 403 })).cause).toBe('denied');
    });

    // The WebDAV client puts the response's status on the error itself.
    it('reads the status a WebDAV error carries', () => {
        expect(describeLoadError(Object.assign(new Error('Invalid response: 403 Forbidden'), { status: 403 })).cause)
            .toBe('denied');
        expect(describeLoadError(Object.assign(new Error('Invalid response: 401 Unauthorized'), { status: 401 })).cause)
            .toBe('credentials');
    });

    it('reads rejected keys as the credentials, not as access', () => {
        expect(describeLoadError({ name: 'InvalidAccessKeyId', $metadata: { httpStatusCode: 403 } }).cause)
            .toBe('credentials');
        expect(describeLoadError({ name: 'SignatureDoesNotMatch' }).cause).toBe('credentials');
        expect(describeLoadError(new HttpErrorResponse({
            status: 400, error: { fieldErrors: [{ errorCode: 'InvalidAccessKeyId' }] },
        })).cause).toBe('credentials');
    });

    // RunPod refuses a wrong signing region with a 401 AccessDenied that names the right one.
    it('reads a signing-region refusal as the region, naming the region asked for', () => {
        const runpod = {
            name: 'AccessDenied', Code: 'AccessDenied', $metadata: { httpStatusCode: 401 },
            message: "the authorization header is malformed; the region 'us-east-1' is wrong; expecting 'eu-cz-1'",
        };
        const problem = describeLoadError(runpod);
        expect(problem.cause).toBe('region');
        expect(problem.detail).toContain('eu-cz-1');
        expect(describeLoadError({ name: 'AuthorizationHeaderMalformed' }).cause).toBe('region');
    });

    it('reads the server\'s WrongRegion 422 and names the region it carries', () => {
        const problem = describeLoadError(new HttpErrorResponse({
            status: 422,
            error: {
                fieldErrors: [{ field: 'region', errorCode: 'WrongRegion' }],
                regionMismatch: { signedRegion: 'us-east-1', expectedRegion: 'eu-cz-1' },
            },
        }));
        expect(problem.cause).toBe('region');
        expect(problem.detail).toContain('region eu-cz-1');
    });

    it('never shows a region that is not a plain name', () => {
        const problem = describeLoadError(new HttpErrorResponse({
            status: 422,
            error: { fieldErrors: [{ errorCode: 'WrongRegion' }], regionMismatch: { expectedRegion: 'evil.example.com/x' } },
        }));
        expect(problem.cause).toBe('region');
        expect(problem.detail).not.toContain('evil');
    });

    it('tailors the advice to the connection the form has, and keeps a partition\'s own host suffix', () => {
        expect(regionAdvice('eu-west-1', { serviceEndpoint: 'https://s3.us-east-1.amazonaws.com' }))
            .toContain('s3.eu-west-1.amazonaws.com');
        expect(regionAdvice('cn-north-1', { serviceEndpoint: 'https://s3.us-east-1.amazonaws.com' }))
            .toContain('s3.cn-north-1.amazonaws.com.cn');
        expect(regionAdvice('eu-west-1', { serviceEndpoint: 'https://minio.example.com', region: 'us-east-1' }))
            .toContain('set its Region to eu-west-1, or clear it');
    });

    it('reads an address that does not resolve as the network, and a missing bucket as gone', () => {
        expect(describeLoadError(new HttpErrorResponse({
            status: 400, error: { fieldErrors: [{ errorCode: 'UnknownHost' }] },
        })).cause).toBe('network');
        expect(describeLoadError({ name: 'NoSuchBucket', $metadata: { httpStatusCode: 404 } }).cause).toBe('missing');
    });

    it('reads the backend 502 for a host that never answered as the network', () => {
        expect(describeLoadError(new HttpErrorResponse({
            status: 502, error: { fieldErrors: [{ field: 'serviceEndpoint', errorCode: 'StorageUnreachable' }] },
        })).cause).toBe('network');
    });

    // A federated connection's error states.
    describe('a federated connection', () => {
        const coded = (status: number, errorCode: string) => new HttpErrorResponse({
            status, error: { httpStatus: status, errorCode, fieldErrors: [{ field: 'connection', errorCode }] },
        });
        afterEach(() => setProviderName(null));

        it('asks to sign in again when the provider sign-in expired, and offers it', () => {
            setProviderName('Acme Cloud');
            const problem = describeLoadError(coded(409, 'FederatedSignInRequired'), { editableConnection: false });
            expect(problem.cause).toBe('sign-in-required');
            expect(problem.title).toBe('Sign in again');
            expect(problem.detail).toBe('Your sign-in with Acme Cloud has expired. Sign in again to keep working with this storage.');
            expect(problem.signInAgain).toBe(true);
            expect(problem.inConnection).toBeUndefined();
            expect(retryable(problem)).toBe(false);
        });

        it('says access was removed and to contact the provider, offering no sign-in', () => {
            setProviderName('Acme Cloud');
            const problem = describeLoadError(coded(403, 'FederatedAccessRevoked'));
            expect(problem.cause).toBe('access-revoked');
            expect(problem.title).toBe('Your access was removed');
            expect(problem.detail).toBe('Contact Acme Cloud to get it back.');
            expect(problem.signInAgain).toBeUndefined();
            expect(retryable(problem)).toBe(false);
        });

        // The token names a policy the provider no longer has; only the provider's admin can fix it.
        it('says the provider assigned no storage yet and to ask for a policy, offering no sign-in and no Try again', () => {
            setProviderName('Acme Cloud');
            const problem = describeLoadError(coded(403, 'ProviderPolicyMissing'));
            expect(problem.cause).toBe('policy-missing');
            expect(problem.title).toBe('No storage assigned to you yet');
            expect(problem.detail).toBe('Acme Cloud has not given you access to any storage yet. Ask them to assign you a policy.');
            expect(problem.signInAgain).toBeUndefined();
            expect(problem.inConnection).toBeUndefined();
            expect(retryable(problem)).toBe(false);
        });

        // The provider refused Stream Vessel's own lookup; its setup, not the user's access.
        it('says the provider\'s setup blocks access, not the user\'s access, offering no sign-in and no Try again', () => {
            setProviderName('Acme Cloud');
            const problem = describeLoadError(coded(403, 'ProviderLookupRefused'));
            expect(problem.cause).toBe('provider-setup');
            expect(problem.title).toBe('Acme Cloud\'s setup is blocking access');
            expect(problem.detail).toBe('This is a setting on Acme Cloud\'s side, not a problem with your access. Ask them to fix it.');
            expect(problem.signInAgain).toBeUndefined();
            expect(problem.inConnection).toBeUndefined();
            expect(retryable(problem)).toBe(false);
        });

        it('reads a lookup host the deployment does not allow as the provider\'s setup too', () => {
            const problem = describeLoadError(coded(403, 'ProviderLookupEndpointNotAllowed'));
            expect(problem.cause).toBe('provider-setup');
            expect(problem.title).toBe('Your storage provider\'s setup is blocking access');
            expect(retryable(problem)).toBe(false);
        });

        it('leaves a lookup the backend did not understand generic, so Try again stays', () => {
            const problem = describeLoadError(coded(502, 'ProviderLookupFailed'));
            expect(isFederatedCause(problem.cause)).toBe(false);
            expect(retryable(problem)).toBe(true);
        });

        it('names "your storage provider" where the install gave no name', () => {
            expect(describeLoadError(coded(403, 'FederatedAccessRevoked')).detail)
                .toBe('Contact your storage provider to get it back.');
            expect(describeLoadError(coded(503, 'FederatedKeysUnavailable')).title)
                .toBe('Your storage provider gave no keys for this connection');
            expect(describeLoadError(coded(403, 'ProviderPolicyMissing')).detail)
                .toBe('Your storage provider has not given you access to any storage yet. Ask them to assign you a policy.');
            expect(describeLoadError(coded(403, 'ProviderLookupRefused')).title)
                .toBe('Your storage provider\'s setup is blocking access');
        });

        it('says the provider gave no keys, without offering Try again', () => {
            setProviderName('Acme Cloud');
            const problem = describeLoadError(coded(503, 'FederatedKeysUnavailable'));
            expect(problem.cause).toBe('keys-unavailable');
            expect(problem.title).toBe('Acme Cloud gave no keys for this connection');
            expect(retryable(problem)).toBe(false);
        });

        it('shows an unreachable storage as the usual unreachable state', () => {
            const problem = describeLoadError(new HttpErrorResponse({
                status: 502, error: { errorCode: 'StorageUnreachable', fieldErrors: [{ field: 'connection', errorCode: 'StorageUnreachable' }] },
            }));
            expect(problem.cause).toBe('network');
            expect(problem.title).toBe('Could not reach the storage');
            expect(retryable(problem)).toBe(true);
        });

        it('never lets editing the connection be the fix', () => {
            const owner = { editableConnection: true };
            for (const [status, code] of [[409, 'FederatedSignInRequired'], [403, 'FederatedAccessRevoked'], [403, 'ProviderPolicyMissing'], [403, 'ProviderLookupRefused'], [403, 'ProviderLookupEndpointNotAllowed'], [503, 'FederatedKeysUnavailable']] as const) {
                expect(editingFixes(describeLoadError(coded(status, code), owner), owner), code).toBe(false);
            }
        });
    });

    describe('a role connection', () => {
        const owner = { editableConnection: true };
        const backend = (status: number, field: string | null, errorCode: string, message?: string) => new HttpErrorResponse({ status, error: { fieldErrors: [{ field, errorCode }], provider: message ? { status: 403, message } : null } });

        it('reads a denied AssumeRole as the role, not as access to the bucket, and quotes STS', () => {
            const problem = describeLoadError(backend(403, 'roleArn', 'AssumeRoleDenied', 'not authorized to perform: sts:AssumeRole'), { ...owner, provider: 'aws' });
            expect(problem.cause).toBe('role');
            expect(problem.title).toBe("The connection's role could not be assumed");
            expect(problem.detail).toContain('trust policy');
            expect(problem.detail).toContain('STS said: “not authorized to perform: sts:AssumeRole”');
            expect(retryable(problem)).toBe(false);
        });

        it('reads an STS-rejected role ARN as the role too', () => {
            expect(describeLoadError(backend(422, 'roleArn', 'InvalidRoleArn')).cause).toBe('role');
        });

        it('words the role by provider', () => {
            const minio = describeLoadError(backend(403, 'roleArn', 'AssumeRoleDenied'), { ...owner, provider: 'minio' });
            expect(minio.title).toBe('The server refused the connection temporary credentials');
            expect(minio.detail).toContain('may call STS AssumeRole');
            expect(minio.detail).not.toContain('trust policy');
            expect(describeLoadError(backend(403, 'roleArn', 'AssumeRoleDenied'), { ...owner, provider: 'ceph' }).detail)
                .toContain('policy on the cluster');
        });

        it('tells someone it is shared with to ask the owner, without STS\'s words', () => {
            const problem = describeLoadError(backend(403, 'roleArn', 'AssumeRoleDenied', 'arn:aws:iam::1:user/owner is not authorized'), { editableConnection: false });
            expect(problem.detail).toBe("Ask the connection's owner to check its role.");
            expect(problem.detail).not.toContain('arn:aws');
            expect(editingFixes(problem, { editableConnection: false })).toBe(false);
            expect(describeLoadError(backend(502, 'stsEndpoint', 'StorageUnreachable'), { editableConnection: false }).detail)
                .toContain("ask the connection's owner");
        });

        // A pane restored from an older workspace may not say who owns the connection: STS's words stay out.
        it('treats a viewer it cannot place as someone the connection is shared with', () => {
            expect(describeLoadError(backend(403, 'roleArn', 'AssumeRoleDenied', 'arn:aws:iam::1:user/owner'), {}).detail)
                .toBe("Ask the connection's owner to check its role.");
        });

        it('words a role on an unknown provider so it fits any', () => {
            const detail = describeLoadError(backend(403, 'roleArn', 'AssumeRoleDenied'), { ...owner, provider: 'other' }).detail;
            expect(detail).toContain('role settings');
            expect(detail).not.toContain('trust policy');
        });

        it('offers to edit an STS endpoint that did not answer', () => {
            const problem = describeLoadError(backend(502, 'stsEndpoint', 'StorageTlsFailed'));
            expect(editingFixes(problem, { editableConnection: true })).toBe(true);
        });

        it('names the STS endpoint when it never answered, and offers to retry', () => {
            const problem = describeLoadError(backend(502, 'stsEndpoint', 'StorageUnreachable'), owner);
            expect(problem.cause).toBe('network');
            expect(problem.title).toBe("Could not reach the connection's STS endpoint");
            expect(problem.detail).toContain('STS endpoint address');
            expect(retryable(problem)).toBe(true);
        });

        it('keeps the storage wording when STS is the storage endpoint', () => {
            const problem = describeLoadError(backend(502, 'serviceEndpoint', 'UnknownHost'));
            expect(problem.title).toBe('Could not reach the storage');
        });
    });

    describe('editingFixes', () => {
        const owner = { editableConnection: true, editableScope: false };
        const http = (status: number, errorCode?: string, field?: string) => new HttpErrorResponse({ status, error: errorCode ? { fieldErrors: [{ field, errorCode }] } : null });
        const fixes = (error: any, scope: any = owner) => editingFixes(describeLoadError(error), scope);

        it('the role, the keys, the region and an address that does not resolve', () => {
            expect(fixes(http(403, 'AssumeRoleDenied', 'roleArn')), 'role').toBe(true);
            expect(fixes(http(422, 'InvalidAccessKeyId', 'accessKey')), 'keys').toBe(true);
            expect(fixes({ name: 'SignatureDoesNotMatch', $metadata: { httpStatusCode: 403 } }), 'device keys').toBe(true);
            expect(fixes(http(422, 'WrongRegion', 'region')), 'region').toBe(true);
            expect(fixes(http(502, 'UnknownHost', 'serviceEndpoint')), 'address').toBe(true);
        });

        it('not what the form cannot fix: an outage, throttling, a policy refusal, a lost file', () => {
            expect(fixes(http(0)), 'network').toBe(false);
            expect(fixes(http(502, 'StorageUnreachable', 'serviceEndpoint')), 'unreachable').toBe(false);
            expect(fixes({ name: 'HostNameError', message: 'Failed to fetch' }), 'device fetch').toBe(false);
            expect(fixes(http(429)), 'busy').toBe(false);
            expect(fixes(http(403, 'AccessDenied')), 'denied').toBe(false);
            expect(fixes(http(404, 'NoSuchKey')), 'item').toBe(false);
        });

        // The server's own 401 means this app's sign-in ran out; the connection's keys are not the cause.
        it("not this app's own sign-in running out", () => {
            expect(fixes(http(401))).toBe(false);
        });

        it('a missing bucket only where the connection\'s bucket path names it', () => {
            const missing = http(404, 'NoSuchBucket');
            expect(fixes(missing, { editableConnection: true, editableScope: false })).toBe(false);
            expect(fixes(missing, { editableConnection: true, editableScope: true })).toBe(true);
        });

        it('never for someone who may not edit the connection', () => {
            expect(fixes(http(403, 'AssumeRoleDenied', 'roleArn'), { editableConnection: false })).toBe(false);
            expect(fixes(http(403, 'AssumeRoleDenied', 'roleArn'), null)).toBe(false);
        });
    });

    it('reads the backend refusing a scoped connection as denied', () => {
        expect(describeLoadError(new HttpErrorResponse({
            status: 400, error: { fieldErrors: [{ errorCode: 'PrefixForbidden' }] },
        })).cause).toBe('denied');
    });

    // "Failed to load files: Failed to fetch" — and an SDK or HttpClient message
    // carries the request URL, which carries the customer's folder names.
    it('never repeats the raw error text', () => {
        const problem = describeLoadError(new Error('Http failure response for https://x/be?prefix=Invoices/: 502'));
        expect(problem.cause).toBe('other');
        expect(JSON.stringify(loadProblemToast(problem))).not.toContain('Invoices');
        expect(JSON.stringify(loadProblemToast(describeLoadError(new TypeError('Failed to fetch'))))).not.toContain('Failed to fetch');
    });

    it('keeps the sentence of an error written for the reader as the next step', () => {
        expect(describeLoadError(new HostGrantDeniedError('s3.example.com')).detail)
            .toBe('Allow access to s3.example.com and try again.');
        const problem = describeLoadError(userFacing(new TypeError('Your proxy refused the request. Check its settings.')));
        expect(problem.cause).toBe('network');
        expect(problem.detail).toBe('Your proxy refused the request. Check its settings.');
    });

    describe("a provider's own answer", () => {
        const relayed = (status: number, errorCode: string | null, provider: {
            status: number;
            message: string | null;
        }) => new HttpErrorResponse({
            status,
            url: 'https://x/be/api/s3/list/page?prefix=Invoices/',
            error: { fieldErrors: errorCode ? [{ field: null, errorCode }] : [], provider },
        });

        it('quotes what the provider said about a refusal, and does not offer a retry', () => {
            const problem = describeLoadError(relayed(422, 'InvalidArgument', { status: 400, message: 'Invalid max-keys' }));
            expect(problem.title).toBe('The storage refused this request');
            expect(problem.detail).toBe('The storage said: “Invalid max-keys” (InvalidArgument · HTTP 400).');
            expect(retryable(problem)).toBe(false);
            expect(JSON.stringify(loadProblemToast(problem))).not.toContain('Invoices');
        });

        it('names the status of a refusal that came without a message', () => {
            expect(describeLoadError(relayed(422, null, { status: 400, message: null })).detail)
                .toBe('The storage answered HTTP 400 without saying why.');
        });

        it("names the provider when the connection's provider is known", () => {
            const problem = describeLoadError(relayed(422, 'InvalidArgument', { status: 400, message: 'Invalid max-keys' }), { provider: 'r2' });
            expect(problem.title).toBe('Cloudflare R2 refused this request');
            const silent = describeLoadError(relayed(422, null, { status: 400, message: null }), { provider: 'r2' });
            expect(silent.detail).toBe('Cloudflare R2 answered HTTP 400 without saying why.');
            expect(problem.detail).toBe('Cloudflare R2 said: “Invalid max-keys” (InvalidArgument · HTTP 400).');
        });

        it("quotes a device connection's S3 error the same way", () => {
            const problem = describeLoadError({ name: 'InvalidArgument', message: 'Invalid max-keys', $metadata: { httpStatusCode: 400 } });
            expect(problem.detail).toBe('The storage said: “Invalid max-keys” (InvalidArgument · HTTP 400).');
        });

        it("reads a provider's 401, which the server relays as a 422, as rejected credentials", () => {
            expect(describeLoadError(relayed(422, 'Unauthorized', { status: 401, message: 'Missing or invalid authentication credentials.' })).cause)
                .toBe('credentials');
        });

        it('asks to wait when the provider is throttling', () => {
            const problem = describeLoadError(relayed(429, 'SlowDown', { status: 503, message: 'Reduce your request rate.' }));
            expect(problem.title).toBe('The storage is busy');
            expect(retryable(problem)).toBe(true);
        });

        it('offers a retry when the provider itself failed', () => {
            const problem = describeLoadError(relayed(502, 'InternalError', { status: 503, message: 'We encountered an internal error.' }));
            expect(problem.title).toBe('The storage had a problem');
            expect(problem.detail)
                .toBe('It answered: “We encountered an internal error.” (InternalError · HTTP 503). Try again in a moment.');
            expect(retryable(problem)).toBe(true);
            expect(describeLoadError(relayed(502, null, { status: 500, message: null })).detail)
                .toBe('It answered HTTP 500. Try again in a moment.');
        });

        it('calls a missing bucket not found without claiming it once existed', () => {
            const problem = describeLoadError(relayed(404, 'NoSuchBucket', { status: 404, message: 'The specified bucket does not exist' }));
            expect(problem.title).toBe('Bucket not found');
            expect(problem.detail).not.toContain('no longer');
            expect(problem.detail).toContain('no bucket with this name');
        });

        it('names the missing bucket when the explorer knows it', () => {
            const problem = describeLoadError(relayed(404, 'NoSuchBucket', { status: 404, message: 'The specified bucket does not exist' }), { rootId: 'photos-2024' });
            expect(problem.detail).toBe("There's no bucket named “photos-2024” on this connection. "
                + 'It may have been deleted or renamed, or the name may be wrong.');
        });

        it('tells a missing object from a missing bucket', () => {
            expect(describeLoadError(relayed(404, 'NoSuchKey', { status: 404, message: 'The specified key does not exist.' })).cause)
                .toBe('item-missing');
        });

        it('does not read a 404 the storage never sent as a missing item', () => {
            const ownNotFound = new HttpErrorResponse({ status: 404, error: { httpStatus: 404, fieldErrors: [] } });
            expect(describeLoadError(ownNotFound).cause).toBe('other');
        });
    });

    it('carries a refused browser read for the remedy, and keeps its message as the detail', () => {
        const blocked = new BrowserReadBlocked({ connectionId: 'c', rootId: 'b' }, 'a.zip', 'https://signed');

        const problem = describeLoadError(new Error('wrapped', { cause: blocked }));

        expect(problem.blocked).toBe(blocked);
        expect(describeLoadError(blocked).detail).toBe(blocked.message);
        expect(describeLoadError(new Error('x')).blocked).toBeUndefined();
    });
});
