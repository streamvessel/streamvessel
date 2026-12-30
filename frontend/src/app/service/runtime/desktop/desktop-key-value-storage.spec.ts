import { NgZone } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom, take } from 'rxjs';
import { KeyValueChange } from '../key-value-storage';
import { DesktopKeyValueStorage } from './desktop-key-value-storage';
import { ElectronAPI } from './electron-api';
import { fromInsideZone, fromOutsideZone } from '../testing/outside-zone';

function makeFakeApi(): {
    api: ElectronAPI;
    emitChange: (key: string, value: unknown) => void;
    listenerInstalls: () => number;
} {
    let changeHandler: ((event: {
        key: string;
        value: unknown;
    }) => void) | null = null;
    let installs = 0;
    const store = new Map<string, unknown>();
    const api: ElectronAPI = {
        storage: {
            get: async <T>(k: string) => store.get(k) as T | undefined,
            set: async (k: string, v: unknown) => { store.set(k, v); },
            remove: async (k: string) => { store.delete(k); },
            getAllWithPrefix: async (prefix: string) => {
                const out: Record<string, unknown> = {};
                for (const [k, v] of store)
                    if (k.startsWith(prefix))
                        out[k] = v;
                return out;
            },
            onChanged: (cb) => { installs++; changeHandler = cb; return () => { changeHandler = null; }; },
        },
        runtime: { version: '0.1.0', storageEncrypted: true },
        updater: { onStatus: () => () => undefined, apply: async () => undefined, getStatus: async () => null, check: async () => ({ state: 'unsupported' as const }) },
        probe: { get: async () => ({ status: 0, failure: 'blocked' }), cancel: () => undefined },
        menu: { set: () => undefined, onCommand: () => () => undefined, native: () => undefined, state: () => undefined },
        downloads: { save: async () => undefined },
        signIn: { listen: async () => '', open: async () => null, cancel: () => undefined },
        defaultApp: { open: () => Promise.resolve(), cancel: () => undefined, onProgress: () => () => undefined },
    };
    return {
        api,
        emitChange: (key, value) => changeHandler?.({ key, value }),
        listenerInstalls: () => installs,
    };
}

describe('DesktopKeyValueStorage', () => {
    let storage: DesktopKeyValueStorage;
    let emitChange: (key: string, value: unknown) => void;
    let listenerInstalls: () => number;

    beforeEach(() => {
        const fake = makeFakeApi();
        (window as any).electronAPI = fake.api;
        emitChange = fake.emitChange;
        listenerInstalls = fake.listenerInstalls;
        TestBed.configureTestingModule({ providers: [DesktopKeyValueStorage] });
        storage = TestBed.inject(DesktopKeyValueStorage);
    });

    afterEach(() => {
        delete (window as any).electronAPI;
    });

    it('stores and retrieves values via electronAPI', async () => {
        await storage.set('foo', { v: 1 });
        expect(await storage.get('foo')).toEqual({ v: 1 });
    });

    it('removes values', async () => {
        await storage.set('foo', 'bar');
        await storage.remove('foo');
        expect(await storage.get('foo')).toBeUndefined();
    });

    it('filters by prefix', async () => {
        await storage.set('S3C_a', 1);
        await storage.set('S3C_b', 2);
        await storage.set('other', 3);
        const all = await storage.getAllWithPrefix('S3C_');
        expect(Object.keys(all).sort()).toEqual(['S3C_a', 'S3C_b']);
    });

    it('emits a change inside the Angular zone', () => {
        let inZone: boolean;
        fromInsideZone(() => storage.onChangedWithPrefix('').subscribe(() => inZone = NgZone.isInAngularZone()));
        fromOutsideZone(() => emitChange('a', 1));
        expect(inZone).toBe(true);
    });

    it('emits changes for keys matching the prefix', async () => {
        const promise = firstValueFrom(storage.onChangedWithPrefix('S3C_').pipe(take(1)));
        emitChange('S3C_alpha', 42);
        expect(await promise).toEqual({ key: 'S3C_alpha', value: 42 });
    });

    it('does not emit changes for keys outside the prefix', () => new Promise<void>(resolve => {
        const received: KeyValueChange[] = [];
        storage.onChangedWithPrefix('S3C_').subscribe((c) => received.push(c));
        emitChange('other-key', 99);
        setTimeout(() => {
            expect(received).toEqual([]);
            resolve();
        }, 10);
    }));

    // The main process emits `{ key, value: undefined }` on remove (safe-kv.ts),
    // which is the seam's set-vs-remove signal.
    it('surfaces removals as an undefined value', async () => {
        const promise = firstValueFrom(storage.onChangedWithPrefix('S3C_').pipe(take(1)));
        emitChange('S3C_alpha', undefined);
        expect(await promise).toEqual({ key: 'S3C_alpha', value: undefined });
    });

    it('installs the IPC listener lazily and only once', () => {
        expect(listenerInstalls()).toBe(0);
        storage.onChangedWithPrefix('S3C_').subscribe();
        storage.onChangedWithPrefix('other_').subscribe();
        expect(listenerInstalls()).toBe(1);
    });
});
