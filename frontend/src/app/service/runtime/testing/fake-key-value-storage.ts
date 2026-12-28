import { Observable, Subject } from 'rxjs';
import { filter } from 'rxjs/operators';
import { KeyValueChange, KeyValueStorage } from '../key-value-storage';

// Shared in-memory KeyValueStorage test double. `store` is seedable and
// inspectable; push into `changes$` to simulate writes arriving from another
// context (second tab/window). Pass echoWrites=true to mirror the extension
// adapter, where chrome.storage.onChanged also fires for this context's own
// writes.
export class FakeKeyValueStorage extends KeyValueStorage {
    readonly store = new Map<string, unknown>();
    readonly changes$ = new Subject<KeyValueChange>();

    constructor(private readonly echoWrites = false) {
        super();
    }

    async get<T>(key: string): Promise<T | undefined> {
        return this.store.get(key) as T | undefined;
    }

    async set(key: string, value: unknown): Promise<void> {
        this.store.set(key, value);
        if (this.echoWrites) this.changes$.next({ key, value });
    }

    async remove(key: string): Promise<void> {
        this.store.delete(key);
        if (this.echoWrites) this.changes$.next({ key, value: undefined });
    }

    async getAllWithPrefix(prefix: string): Promise<Record<string, unknown>> {
        const result: Record<string, unknown> = {};
        for (const [key, value] of this.store) {
            if (key.startsWith(prefix)) result[key] = value;
        }
        return result;
    }

    onChangedWithPrefix(prefix: string): Observable<KeyValueChange> {
        return this.changes$.asObservable().pipe(
            filter(change => change.key.startsWith(prefix)),
        );
    }
}
