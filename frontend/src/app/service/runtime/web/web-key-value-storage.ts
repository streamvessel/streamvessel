import { Injectable } from '@angular/core';
import { fromEvent, Observable } from 'rxjs';
import { filter, map } from 'rxjs/operators';
import { KeyValueChange, KeyValueStorage } from '../key-value-storage';

// Keys are namespaced under 'kv:' so seam-managed entries never alias legacy
// raw-localStorage keys (S3StateService's one-time import relies on this).
const NAMESPACE = 'kv:';

@Injectable()
export class WebKeyValueStorage extends KeyValueStorage {
    async get<T>(key: string): Promise<T | undefined> {
        return this.parse<T>(localStorage.getItem(NAMESPACE + key));
    }

    async set(key: string, value: unknown): Promise<void> {
        localStorage.setItem(NAMESPACE + key, JSON.stringify(value));
    }

    async remove(key: string): Promise<void> {
        localStorage.removeItem(NAMESPACE + key);
    }

    async getAllWithPrefix(prefix: string): Promise<Record<string, unknown>> {
        const result: Record<string, unknown> = {};
        for (let i = 0; i < localStorage.length; i++) {
            const storageKey = localStorage.key(i);
            if (storageKey && storageKey.startsWith(NAMESPACE + prefix)) {
                const value = this.parse(localStorage.getItem(storageKey));
                if (value !== undefined) {
                    result[storageKey.slice(NAMESPACE.length)] = value;
                }
            }
        }
        return result;
    }

    // The window 'storage' event only fires in OTHER tabs, never the writing
    // one — same-tab change notification is not supported on web. A null
    // event key means localStorage.clear() — ignored, no per-key attribution
    // is possible.
    onChangedWithPrefix(prefix: string): Observable<KeyValueChange> {
        return fromEvent<StorageEvent>(window, 'storage').pipe(
            filter(event => event.key !== null && event.key.startsWith(NAMESPACE + prefix)),
            map(event => ({
                key: event.key.slice(NAMESPACE.length),
                value: event.newValue === null ? undefined : this.parse(event.newValue),
            })),
        );
    }

    private parse<T>(raw: string | null): T | undefined {
        if (raw === null) {
            return undefined;
        }
        try {
            return JSON.parse(raw) as T;
        } catch {
            return undefined;
        }
    }
}
