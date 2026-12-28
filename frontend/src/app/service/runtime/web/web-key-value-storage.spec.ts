import { WebKeyValueStorage } from './web-key-value-storage';

describe('WebKeyValueStorage', () => {
    let storage: WebKeyValueStorage;

    beforeEach(() => {
        localStorage.clear();
        storage = new WebKeyValueStorage();
    });

    afterEach(() => localStorage.clear());

    it('round-trips a value', async () => {
        await storage.set('some-key', { a: 1 });
        await expect(storage.get('some-key')).resolves.toEqual({ a: 1 });
    });

    it('namespaces keys under kv: in localStorage', async () => {
        await storage.set('some-key', 'v');
        expect(localStorage.getItem('kv:some-key')).toBe('"v"');
        expect(localStorage.getItem('some-key')).toBeNull();
    });

    it('get resolves undefined for a corrupt (non-JSON) value', async () => {
        localStorage.setItem('kv:corrupt', '{not json');
        await expect(storage.get('corrupt')).resolves.toEqual(undefined);
    });

    it('remove deletes the value', async () => {
        await storage.set('some-key', 'v');
        await storage.remove('some-key');
        await expect(storage.get('some-key')).resolves.toEqual(undefined);
    });

    it('getAllWithPrefix returns only namespaced keys matching the prefix, un-namespaced', async () => {
        await storage.set('pre_a', 1);
        await storage.set('pre_b', [true]);
        await storage.set('other', 'x');
        localStorage.setItem('pre_raw', 'legacy'); // un-namespaced — must be ignored
        await expect(storage.getAllWithPrefix('pre_')).resolves.toEqual({ pre_a: 1, pre_b: [true] });
    });

    it('onChangedWithPrefix emits namespaced-stripped key/value pairs for matching cross-tab events', () => {
        const changes: unknown[] = [];
        const sub = storage.onChangedWithPrefix('pre_').subscribe(c => changes.push(c));
        window.dispatchEvent(new StorageEvent('storage', { key: 'kv:pre_a', newValue: '1' }));
        window.dispatchEvent(new StorageEvent('storage', { key: 'kv:other', newValue: '"x"' }));
        window.dispatchEvent(new StorageEvent('storage', { key: 'kv:pre_b', newValue: null })); // removal
        window.dispatchEvent(new StorageEvent('storage', { key: null, newValue: null })); // localStorage.clear()
        window.dispatchEvent(new StorageEvent('storage', { key: 'pre_raw', newValue: '"legacy"' })); // un-namespaced
        sub.unsubscribe();
        expect(changes).toEqual([
            { key: 'pre_a', value: 1 },
            { key: 'pre_b', value: undefined },
        ]);
    });

});
