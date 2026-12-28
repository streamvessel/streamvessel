import type { Mock } from 'vitest';
import { NgZone } from '@angular/core';
import { ExtensionKeyValueStorage } from './extension-key-value-storage';
import { KeyValueChange } from '../key-value-storage';
import { fromInsideZone, fromOutsideZone } from '../testing/outside-zone';

describe('ExtensionKeyValueStorage', () => {
    let storage: ExtensionKeyValueStorage;
    let store: Record<string, unknown>;
    let addListener: Mock;
    let originalChrome: any;

    function fireOnChanged(changes: Record<string, {
        newValue?: unknown;
        oldValue?: unknown;
    }>, areaName = 'local'): void {
        const listener = vi.mocked(addListener).mock.lastCall[0] as (c: unknown, a: string) => void;
        listener(changes, areaName);
    }

    beforeEach(() => {
        originalChrome = (globalThis as any).chrome;
        store = {};
        addListener = vi.fn();
        (globalThis as any).chrome = {
            storage: {
                local: {
                    get: (keys: string[] | null) => {
                        if (keys === null)
                            return Promise.resolve({ ...store });
                        const out: Record<string, unknown> = {};
                        for (const k of keys) {
                            if (k in store)
                                out[k] = store[k];
                        }
                        return Promise.resolve(out);
                    },
                    set: (items: Record<string, unknown>) => {
                        Object.assign(store, items);
                        return Promise.resolve();
                    },
                    remove: (key: string) => {
                        delete store[key];
                        return Promise.resolve();
                    },
                },
                onChanged: { addListener },
            },
        };
        storage = new ExtensionKeyValueStorage(new NgZone({}));
    });

    afterEach(() => {
        (globalThis as any).chrome = originalChrome;
    });

    it('round-trips a value through chrome.storage.local', async () => {
        await storage.set('some-key', { a: 1 });
        await expect(storage.get('some-key')).resolves.toEqual({ a: 1 });
        await storage.remove('some-key');
        await expect(storage.get('some-key')).resolves.toEqual(undefined);
    });

    it('getAllWithPrefix filters keys by prefix', async () => {
        store['pre_a'] = 1;
        store['pre_b'] = [true];
        store['other'] = 'x';
        await expect(storage.getAllWithPrefix('pre_')).resolves.toEqual({ pre_a: 1, pre_b: [true] });
    });

    it('emits a change inside the Angular zone', () => {
        let inZone: boolean;
        fromInsideZone(() => storage.onChangedWithPrefix('').subscribe(() => inZone = NgZone.isInAngularZone()));
        fromOutsideZone(() => fireOnChanged({ a: { newValue: 1 } }));
        expect(inZone).toBe(true);
    });

    // As a browser event would: a subscriber that only fills a cache stays out of change detection.
    it('leaves a change outside the zone for a subscriber outside it', () => {
        let inZone: boolean;
        fromOutsideZone(() => storage.onChangedWithPrefix('').subscribe(() => inZone = NgZone.isInAngularZone()));
        fromOutsideZone(() => fireOnChanged({ a: { newValue: 1 } }));
        expect(inZone).toBe(false);
    });

    // Each entry from outside is a change detection pass: a key nobody asked for costs none.
    it('enters the zone only for the keys a subscriber asked for', () => {
        const zone = new NgZone({});
        const run = vi.spyOn(zone, 'run');
        const zoned = new ExtensionKeyValueStorage(zone);
        fromInsideZone(() => zoned.onChangedWithPrefix('pre_').subscribe());
        fromOutsideZone(() => fireOnChanged({ other: { newValue: 1 } }));
        expect(run).not.toHaveBeenCalled();
    });

    it('onChangedWithPrefix emits only matching keys and maps removals to value undefined', () => {
        const changes: KeyValueChange[] = [];
        const sub = storage.onChangedWithPrefix('pre_').subscribe(c => changes.push(c));

        fireOnChanged({ pre_a: { newValue: 1, oldValue: undefined } });
        fireOnChanged({ other: { newValue: 'x' } });
        fireOnChanged({ pre_b: { oldValue: [true] } }); // removal: no newValue

        sub.unsubscribe();
        expect(changes).toEqual([
            { key: 'pre_a', value: 1 },
            { key: 'pre_b', value: undefined },
        ]);
    });

    it('ignores changes from other storage areas', () => {
        const changes: KeyValueChange[] = [];
        const sub = storage.onChangedWithPrefix('pre_').subscribe(c => changes.push(c));

        fireOnChanged({ pre_a: { newValue: 1 } }, 'sync');
        fireOnChanged({ pre_a: { newValue: 2 } }, 'session');

        sub.unsubscribe();
        expect(changes).toEqual([]);
    });

    it('installs the chrome.storage.onChanged listener only once across subscriptions', () => {
        storage.onChangedWithPrefix('a_').subscribe();
        storage.onChangedWithPrefix('b_').subscribe();
        storage.onChangedWithPrefix('c_').subscribe();

        expect(addListener).toHaveBeenCalledTimes(1);
    });
});
