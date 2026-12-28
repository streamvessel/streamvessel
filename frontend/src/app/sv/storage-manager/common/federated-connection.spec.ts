import { HttpErrorResponse } from '@angular/common/http';
import { setProviderName } from '../../../service/server-config/provider-name';
import { federatedErrorCode, federatedLockLabel, federatedLockReason, isFederated } from './federated-connection';

describe('federated connection', () => {
    afterEach(() => setProviderName(null));

    it('is one the backend marks federated; no mode, as from an older backend, is not', () => {
        expect(isFederated({ credentialMode: 'federated' })).toBe(true);
        expect(isFederated({ credentialMode: 'stored-key' })).toBe(false);
        expect(isFederated({})).toBe(false);
        expect(isFederated(null)).toBe(false);
    });

    it('reads its codes from the top of the answer or its first field error, and nothing else', () => {
        const answer = (error: unknown, status = 403) => new HttpErrorResponse({ status, error });
        expect(federatedErrorCode(answer({ errorCode: 'FederatedConnectionLocked' }))).toBe('FederatedConnectionLocked');
        expect(federatedErrorCode(answer({ fieldErrors: [{ field: 'connection', errorCode: 'FederatedAccessRevoked' }] })))
            .toBe('FederatedAccessRevoked');
        expect(federatedErrorCode(answer({ errorCode: 'FederatedSignInRequired' }, 409))).toBe('FederatedSignInRequired');
        expect(federatedErrorCode(answer({
            errorCode: 'ProviderPolicyMissing', fieldErrors: [{ field: 'connection', errorCode: 'ProviderPolicyMissing' }],
        }))).toBe('ProviderPolicyMissing');
        // the server's FederatedAccessAdvice puts no field name on its field error.
        expect(federatedErrorCode(answer({
            errorCode: 'ProviderLookupRefused', fieldErrors: [{ field: null, errorCode: 'ProviderLookupRefused' }],
        }))).toBe('ProviderLookupRefused');
        expect(federatedErrorCode(answer({ errorCode: 'ProviderLookupEndpointNotAllowed' })))
            .toBe('ProviderLookupEndpointNotAllowed');
        // A 502 the retry interceptor retries stays generic.
        expect(federatedErrorCode(answer({ errorCode: 'ProviderLookupFailed' }, 502))).toBeNull();
        expect(federatedErrorCode(answer({ errorCode: 'AccessDenied' }))).toBeNull();
        expect(federatedErrorCode(answer(null))).toBeNull();
        expect(federatedErrorCode({ errorCode: 'FederatedConnectionLocked' })).toBeNull();
    });

    it('names the provider when the install gave its name', () => {
        expect(federatedLockLabel()).toBe('Managed by your storage provider');
        expect(federatedLockReason()).toBe('Your storage provider manages this connection, so it can\'t be changed or removed here.');

        setProviderName('Acme Cloud');
        expect(federatedLockLabel()).toBe('Managed by Acme Cloud');
        expect(federatedLockReason()).toBe('Acme Cloud manages this connection, so it can\'t be changed or removed here.');
    });
});
