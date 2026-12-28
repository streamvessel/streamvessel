import { Injectable } from '@angular/core';
import { RuntimeInfo } from '../runtime-info';

@Injectable()
export class ExtensionRuntimeInfo extends RuntimeInfo {
    getVersion(): string | undefined {
        return chrome.runtime.getManifest().version;
    }

    applyUpdate(): void {
        chrome.runtime.reload();
    }

    getClientId(): string | undefined {
        return chrome.runtime.id;
    }

    credentialEncryptionUnavailable(): boolean {
        return false;
    }
}
