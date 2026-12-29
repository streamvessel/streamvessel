import { FakeKeyValueStorage } from '../../../../service/runtime/testing/fake-key-value-storage';
import { HiddenItemsSetting, SHOW_HIDDEN_ITEMS_KEY } from './hidden-items.service';

describe('HiddenItemsSetting', () => {
    it('hides by default, and remembers Show hidden items across runs', async () => {
        const store = new FakeKeyValueStorage();
        const setting = new HiddenItemsSetting(store);
        expect(await setting.shown()).toBe(false);
        expect(setting.showing).toBe(false);

        const changes: boolean[] = [];
        setting.changes$.subscribe(on => changes.push(on));
        await setting.set(true);
        await setting.set(true);

        expect(changes).toEqual([true]);
        expect(await store.get(SHOW_HIDDEN_ITEMS_KEY)).toBe(true);
        expect(await new HiddenItemsSetting(store).shown()).toBe(true);
    });

    it('stays hidden where the store cannot be read', async () => {
        const store = new FakeKeyValueStorage();
        vi.spyOn(store, 'get').mockRejectedValue(new Error('blocked'));

        expect(await new HiddenItemsSetting(store).shown()).toBe(false);
    });
});
