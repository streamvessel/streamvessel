import { Injectable } from '@angular/core';
import { DiskFailure, LocalDisk } from '../local-disk';

/** Only the desktop app reaches the computer's disk. */
@Injectable()
export class ExtensionLocalDisk extends LocalDisk {
    readonly available = false;

    private refuse(): Promise<never> {
        return Promise.reject(new DiskFailure('ENOTSUP', 'Only the desktop app can open files on this computer.'));
    }

    roots(): Promise<never> { return this.refuse(); }
    openPage(): Promise<never> { return this.refuse(); }
    nextPage(): Promise<never> { return this.refuse(); }
    closePage(): Promise<never> { return this.refuse(); }
    stat(): Promise<never> { return this.refuse(); }
    token(): Promise<never> { return this.refuse(); }
}
