import { KeyValueStorage } from '../../../../service/runtime/key-value-storage';

/**
 * Backed by a record the caller keeps, so a spec can seed it and read it back.
 * Only the methods a connector spec uses; the listeners are not stubbed.
 */
export function fakeKeyValueStorage(held: Record<string, unknown>): Partial<KeyValueStorage> {
    return {
        get: async <T>(key: string) => held[key] as T,
        set: async (key, value) => { held[key] = value; },
        remove: async key => { delete held[key]; },
        getAllWithPrefix: async prefix => Object.fromEntries(
            Object.entries(held).filter(([key]) => key.startsWith(prefix))),
    };
}
