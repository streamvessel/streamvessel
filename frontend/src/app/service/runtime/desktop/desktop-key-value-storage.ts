import { Injectable, NgZone } from '@angular/core';
import { Observable, Subject } from 'rxjs';
import { filter } from 'rxjs/operators';
import { KeyValueChange, KeyValueStorage } from '../key-value-storage';
import { inSubscribersZone } from '../../../utils/zone';
import type {} from './electron-api';

@Injectable()
export class DesktopKeyValueStorage extends KeyValueStorage {
    private readonly allChanges = new Subject<KeyValueChange>();
    private subscribed = false;

    constructor(private zone: NgZone) {
        super();
    }

    get<T>(key: string): Promise<T | undefined> {
        return window.electronAPI!.storage.get<T>(key);
    }

    set(key: string, value: unknown): Promise<void> {
        return window.electronAPI!.storage.set(key, value);
    }

    remove(key: string): Promise<void> {
        return window.electronAPI!.storage.remove(key);
    }

    getAllWithPrefix(prefix: string): Promise<Record<string, unknown>> {
        return window.electronAPI!.storage.getAllWithPrefix(prefix);
    }

    // The main process broadcasts every committed write to all windows, so
    // subscribers receive an echo of their own changes (same as the extension
    // adapter). `value` is undefined when the key was removed — safe-kv.ts
    // emits `{ key, value: undefined }` on remove.
    onChangedWithPrefix(prefix: string): Observable<KeyValueChange> {
        this.ensureSubscribed();
        return this.allChanges.asObservable().pipe(
            filter(change => change.key.startsWith(prefix)),
            inSubscribersZone(this.zone),
        );
    }

    private ensureSubscribed(): void {
        if (this.subscribed) return;
        this.subscribed = true;
        window.electronAPI!.storage.onChanged((event) => {
            this.allChanges.next({ key: event.key, value: event.value });
        });
    }
}
