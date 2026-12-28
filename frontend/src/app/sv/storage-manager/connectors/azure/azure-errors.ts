import { userFacing } from '../../../../service/user-facing-error';
import { AzureErrorBody } from './azure-xml';

/**
 * A request the storage service refused. `status` is what `failureStatus` and
 * `writeConflictOn412` read; `code` is Azure's own (`AuthenticationFailed`, `BlobNotFound`…).
 */
export class AzureBlobError extends Error {
    constructor(readonly status: number, readonly code: string | undefined, message: string) {
        super(message);
        this.name = 'AzureBlobError';
    }
}

/** Azure's answer, worded for a reader where the cause is the connection rather than the item. */
export function azureError(status: number, body: AzureErrorBody): AzureBlobError {
    const code = body.code;
    const explained = explain(status, code);
    const error = new AzureBlobError(status, code, explained ?? (body.message?.split('\n')[0]
        || `The storage service refused the request (${status}${code ? ` ${code}` : ''}).`));
    return explained ? userFacing(error) : error;
}

function explain(status: number, code: string | undefined): string | undefined {
    switch (code) {
        case 'AuthenticationFailed':
            return 'Azure did not accept the SAS token or account key. It may have expired or been '
                + 'regenerated; edit the connection and paste a current one.';
        case 'AuthorizationPermissionMismatch':
        case 'AuthorizationResourceTypeMismatch':
        case 'AuthorizationServiceMismatch':
            return 'The SAS token does not allow this. Create one with the permissions it needs: '
                + 'Read and List to browse, Write, Create and Delete to change files.';
        case 'AuthorizationFailure':
        case 'AuthorizationSourceIPMismatch':
        case 'AuthorizationProtocolMismatch':
            return 'Azure refused this address or connection: the storage account\'s firewall or the '
                + 'SAS token\'s IP and protocol rules do not let this device in.';
        case 'ContainerNotFound':
            return 'That container does not exist in this storage account.';
        case 'AccountIsDisabled':
            return 'This storage account is disabled.';
    }
    if (status === 403) {
        return 'Azure refused the request. Check the SAS token\'s permissions and expiry, or the key.';
    }
    return undefined;
}

/** fetch's bare TypeError: nothing answered, or the browser refused to show the answer. */
export function azureUnreachable(host: string): Error {
    return userFacing(Object.assign(new Error(
        `Could not reach ${host}. Check the account name and endpoint. A storage account that `
        + 'allows only selected networks, or private endpoints, refuses this device too.'),
        { status: 0, name: 'AzureUnreachable' }));
}
