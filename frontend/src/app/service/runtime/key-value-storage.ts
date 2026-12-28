import { Observable } from 'rxjs';

// A change observed in the backing store. `value` is undefined when the key
// was removed (chrome.storage cannot hold undefined and the web adapter
// JSON-serializes, so there is no set-vs-remove ambiguity).
export interface KeyValueChange {
    key: string;
    value: unknown;
}

export abstract class KeyValueStorage {
    abstract get<T>(key: string): Promise<T | undefined>;
    abstract set(key: string, value: unknown): Promise<void>;
    abstract remove(key: string): Promise<void>;
    abstract getAllWithPrefix(prefix: string): Promise<Record<string, unknown>>;
    /** Emits in the zone it was subscribed from on every target, as a browser event does (`inSubscribersZone`). */
    abstract onChangedWithPrefix(prefix: string): Observable<KeyValueChange>;
}
