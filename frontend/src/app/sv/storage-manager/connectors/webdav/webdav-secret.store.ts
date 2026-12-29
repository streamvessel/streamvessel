import { Injectable } from '@angular/core';
import { KeyValueStorage } from '../../../../service/runtime/key-value-storage';
import { DeviceSecretStore } from '../device-secret.store';

export interface WebDavSecret {
    password: string;
}

@Injectable({ providedIn: 'root' })
export class WebDavSecretStore extends DeviceSecretStore<WebDavSecret> {

    constructor(storage: KeyValueStorage) {
        super(storage, isSecret);
    }
}

function isSecret(value: unknown): value is WebDavSecret {
    return !!value && typeof (value as WebDavSecret).password === 'string';
}
