import { HttpErrorResponse } from '@angular/common/http';
import { backendErrorCode } from '../../../service/backend-error-code';
import { providerNameAtStart, providerNameOrDefault } from '../../../service/server-config/provider-name';

/**
 * A connection the provider manages: it cannot be edited, tested, deleted or have CORS
 * applied here. Any connection may be asked: only an S3 account connection carries `credentialMode`,
 * and one without it (an older backend, a device record) is not federated.
 */
export function isFederated(connection: object | null | undefined): boolean {
    return (connection as { credentialMode?: string } | null)?.credentialMode === 'federated';
}

/** Why a federated connection offers no Edit and no Delete; the backend refuses both. */
export function federatedLockReason(): string {
    return `${providerNameAtStart()} manages this connection, so it can't be changed or removed here.`;
}

/** The short label on a federated connection's row. */
export function federatedLockLabel(): string {
    return `Managed by ${providerNameOrDefault()}`;
}

/**
 * The server's error codes that only a federated connection gives:
 * - `FederatedConnectionLocked` (403): an edit, test or delete of it.
 * - `FederatedKeysUnavailable` (503): no keys yet; retrying will not help.
 * - `FederatedSignInRequired` (409): the provider sign-in expired; signing in again fixes it.
 * - `FederatedAccessRevoked` (403): the provider disabled the user or took the policy away;
 *   signing in again cannot fix it.
 * - `ProviderPolicyMissing` (403): the user's token names a policy the provider no longer has; only the
 *   provider's admin can fix it, so neither signing in again nor retrying helps.
 * - `ProviderLookupRefused` (403): the provider refused Stream Vessel's own lookup of the user (its
 *   `lookup-only` policy); a fault in the provider's setup, not the user's access, which only its
 *   admin can fix.
 * - `ProviderLookupEndpointNotAllowed` (403): the provider's lookup host is on a private address this
 *   deployment does not allow; its configuration, not the user's access, and retrying cannot help.
 */
export type FederatedErrorCode =
    'FederatedConnectionLocked' | 'FederatedKeysUnavailable' | 'FederatedSignInRequired' | 'FederatedAccessRevoked'
    | 'ProviderPolicyMissing' | 'ProviderLookupRefused' | 'ProviderLookupEndpointNotAllowed';

const FEDERATED_CODES: ReadonlySet<string> = new Set<FederatedErrorCode>([
    'FederatedConnectionLocked', 'FederatedKeysUnavailable', 'FederatedSignInRequired', 'FederatedAccessRevoked',
    'ProviderPolicyMissing', 'ProviderLookupRefused', 'ProviderLookupEndpointNotAllowed',
]);

/** The federated error code of the server's answer, if it is one: `errorCode`, or its first field error's. */
export function federatedErrorCode(error: unknown): FederatedErrorCode | null {
    if (!(error instanceof HttpErrorResponse)) {
        return null;
    }
    const code = backendErrorCode(error.error);
    return code && FEDERATED_CODES.has(code) ? code as FederatedErrorCode : null;
}
