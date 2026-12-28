import { Injectable } from '@angular/core';
import { RuntimeInfo } from '../runtime-info';

@Injectable()
export class WebRuntimeInfo extends RuntimeInfo {
    getVersion(): string | undefined {
        return undefined;
    }

    applyUpdate(): void {
        throw new Error('RuntimeInfo.applyUpdate is not available in the web runtime target');
    }

    getClientId(): string | undefined {
        return undefined;
    }

    credentialEncryptionUnavailable(): boolean {
        return false;
    }
}
