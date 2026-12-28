import { Injectable, NgZone } from '@angular/core';
import { Observable, Subject } from 'rxjs';
import { filter } from 'rxjs/operators';
import { KeyValueChange, KeyValueStorage } from '../key-value-storage';
import { inSubscribersZone } from '../../../utils/zone';

@Injectable()
export class ExtensionKeyValueStorage extends KeyValueStorage {
    private listenerInstalled = false;
    private readonly allChanges = new Subject<KeyValueChange>();

    constructor(private zone: NgZone) {
        super();
    }

    async get<T>(key: string): Promise<T | undefined> {
        const result = await chrome.storage.local.get([key]);
        return result[key] as T | undefined;
    }

    async set(key: string, value: unknown): Promise<void> {
        await chrome.storage.local.set({ [key]: value });
    }

    async remove(key: string): Promise<void> {
        await chrome.storage.local.remove(key);
    }

    async getAllWithPrefix(prefix: string): Promise<Record<string, unknown>> {
        const all = await chrome.storage.local.get(null);
        const filtered: Record<string, unknown> = {};
        for (const k of Object.keys(all)) {
            if (k.startsWith(prefix)) filtered[k] = all[k];
        }
        return filtered;
    }

    // Note: chrome.storage.onChanged also fires in the context that performed
    // the write, so subscribers receive an echo of their own changes.
    onChangedWithPrefix(prefix: string): Observable<KeyValueChange> {
        this.ensureListenerInstalled();
        return this.allChanges.asObservable().pipe(
            filter(change => change.key.startsWith(prefix)),
            inSubscribersZone(this.zone),
        );
    }

    private ensureListenerInstalled(): void {
        if (this.listenerInstalled) return;
        this.listenerInstalled = true;
        chrome.storage.onChanged.addListener((changes, areaName) => {
            if (areaName !== 'local') return;
            for (const k of Object.keys(changes)) {
                // newValue is undefined when the key was removed.
                this.allChanges.next({ key: k, value: changes[k].newValue });
            }
        });
    }
}
