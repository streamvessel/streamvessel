import { Injectable } from '@angular/core';
import { KeyValueStorage } from '../../../../service/runtime/key-value-storage';
import { AzureBlobAuth } from '../../service/dto/connection';
import { DeviceSecretStore } from '../device-secret.store';

/** The SAS token or the account key, by the kind the record names. */
export interface AzureSecret {
    kind: AzureBlobAuth;
    value: string;
}

@Injectable({ providedIn: 'root' })
export class AzureSecretStore extends DeviceSecretStore<AzureSecret> {

    constructor(storage: KeyValueStorage) {
        super(storage, isSecret);
    }
}

function isSecret(value: unknown): value is AzureSecret {
    const secret = value as AzureSecret;
    return !!secret && (secret.kind === 'sas' || secret.kind === 'key') && typeof secret.value === 'string';
}
