import { Injectable } from '@angular/core';
import { DiskFailure, LocalDisk } from '../local-disk';

/** Only the desktop app reaches the computer's disk. */
@Injectable()
export class ExtensionLocalDisk extends LocalDisk {
    readonly available = false;
    readonly trashName = undefined;

    private refuse(): Promise<never> {
        return Promise.reject(new DiskFailure('ENOTSUP', 'Only the desktop app can open files on this computer.'));
    }

    roots(): Promise<never> { return this.refuse(); }
    openPage(): Promise<never> { return this.refuse(); }
    nextPage(): Promise<never> { return this.refuse(); }
    closePage(): Promise<never> { return this.refuse(); }
    stat(): Promise<never> { return this.refuse(); }
    token(): Promise<never> { return this.refuse(); }
    mkdir(): Promise<never> { return this.refuse(); }
    rename(): Promise<never> { return this.refuse(); }
    moveFolder(): Promise<never> { return this.refuse(); }
    copy(): Promise<never> { return this.refuse(); }
    saveUrl(): Promise<never> { return this.refuse(); }
    isOnDisk(): boolean { return false; }
    trashable(): Promise<never> { return this.refuse(); }
    space(): Promise<never> { return this.refuse(); }
    copyFromFile(): Promise<never> { return this.refuse(); }
    writeBlob(): Promise<never> { return this.refuse(); }
    writeBytes(): Promise<never> { return this.refuse(); }
    removeEmptied(): Promise<never> { return this.refuse(); }
    holds(): Promise<never> { return this.refuse(); }
    trash(): Promise<never> { return this.refuse(); }
    showInFolder(): Promise<never> { return this.refuse(); }
    openWithDefault(): Promise<never> { return this.refuse(); }
    pins(): Promise<never> { return this.refuse(); }
    pin(): Promise<never> { return this.refuse(); }
    unpin(): Promise<never> { return this.refuse(); }
    watch(): Promise<never> { return this.refuse(); }
    dragOut(): boolean { return false; }
}
