import { Injectable } from '@angular/core';
import { RuntimeInfo } from '../runtime-info';
import type {} from './electron-api';

@Injectable()
export class DesktopRuntimeInfo extends RuntimeInfo {
    getVersion(): string | undefined {
        return window.electronAPI?.runtime.version;
    }

    applyUpdate(): void {
        window.electronAPI?.updater.apply().catch((err) => {
            console.error('applyUpdate failed:', err);
        });
    }

    getClientId(): string | undefined {
        return undefined;
    }

    credentialEncryptionUnavailable(): boolean {
        return window.electronAPI?.runtime.storageEncrypted === false;
    }
}
