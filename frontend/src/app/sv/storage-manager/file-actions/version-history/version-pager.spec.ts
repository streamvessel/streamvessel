import { firstValueFrom } from 'rxjs';
import { FakeHistory } from '../../connectors/testing/fake-history';
import { VersionPager } from './version-pager';

describe('VersionPager', () => {
    const scope = { connectionId: 'c1', rootId: 'bucket' };

    it('loads a page at a time and says when the last one has come', async () => {
        const history = new FakeHistory('notes.txt', 2);
        ['one', 'two', 'three', 'four', 'five'].forEach(text => history.save(text));
        const connector = history.connector();
        const pager = new VersionPager(connector, scope, 'notes.txt');

        expect((await firstValueFrom(pager.first())).map(version => version.versionId)).toEqual(['v5', 'v4']);
        expect(pager.complete).toBe(false);
        await firstValueFrom(pager.older());
        const all = await firstValueFrom(pager.older());

        expect(all.map(version => version.versionId)).toEqual(['v5', 'v4', 'v3', 'v2', 'v1']);
        expect(pager.complete).toBe(true);
        // One request per page, never a walk to the end.
        expect(connector.listVersions).toHaveBeenCalledTimes(3);
    });

    it('starts again from the newest after a restore', async () => {
        const history = new FakeHistory('notes.txt', 2);
        ['one', 'two', 'three'].forEach(text => history.save(text));
        const pager = new VersionPager(history.connector(), scope, 'notes.txt');
        await firstValueFrom(pager.first());
        await firstValueFrom(pager.older());

        history.save('four');
        const again = await firstValueFrom(pager.first());

        expect(again.map(version => version.versionId)).toEqual(['v4', 'v3']);
        expect(pager.complete).toBe(false);
    });
});
