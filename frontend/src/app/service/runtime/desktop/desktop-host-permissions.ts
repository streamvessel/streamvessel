import { Injectable } from '@angular/core';
import { HostPermissions } from '../host-permissions';

@Injectable()
export class DesktopHostPermissions extends HostPermissions {
    async contains(_origins: string[]): Promise<boolean> {
        return true;
    }

    async request(_origins: string[]): Promise<boolean> {
        return true;
    }

    // Nothing was ever granted per-origin here, so there is nothing to give back. False
    // rather than true: true would claim a revocation happened.
    async remove(_origins: string[]): Promise<boolean> {
        return false;
    }
}
