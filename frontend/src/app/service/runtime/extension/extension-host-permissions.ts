import { Injectable } from '@angular/core';
import { HostPermissions } from '../host-permissions';

@Injectable()
export class ExtensionHostPermissions extends HostPermissions {
    async contains(origins: string[]): Promise<boolean> {
        return chrome.permissions.contains({ origins });
    }

    async request(origins: string[]): Promise<boolean> {
        return chrome.permissions.request({ origins });
    }

    async remove(origins: string[]): Promise<boolean> {
        return chrome.permissions.remove({ origins });
    }
}
