import type { Mock } from 'vitest';
import { environment } from '../../../../../environments/environment';
import { FolderDeletions } from './folder-deletions.service';
import { StorageRef } from '../../common/connection-scope';
import { ExplorerItem } from '../../common/explorer-item';

describe('FolderDeletions', () => {
    const bucket: StorageRef = { connectionId: 'c1', rootId: 'b' };
    const team = { id: 'team/', parentId: '', name: 'team', isFolder: true } as ExplorerItem;
    const wasTarget = environment.target;
    let deletions: FolderDeletions;

    beforeEach(() => {
        vi.spyOn(window, 'addEventListener');
        vi.spyOn(window, 'removeEventListener');
        deletions = new FolderDeletions();
    });

    afterEach(() => {
        deletions.end(bucket, team);
        environment.target = wasTarget;
    });

    const leaveWarnings = () => vi.mocked((window.addEventListener as Mock)).mock.calls.filter(([type]) => type === 'beforeunload');

    it('asks before the tab is left while a delete runs, and stops asking once it ends', () => {
        environment.target = 'web';

        deletions.start(bucket, team);
        const [[, listener]] = leaveWarnings();
        const event = new Event('beforeunload', { cancelable: true });
        (listener as EventListener)(event);
        deletions.end(bucket, team);

        expect(event.defaultPrevented).toBe(true);
        expect(window.removeEventListener).toHaveBeenCalledWith('beforeunload', listener);
    });

    it('never holds the desktop window open', () => {
        environment.target = 'desktop';

        deletions.start(bucket, team);

        expect(leaveWarnings()).toEqual([]);
    });

    it('compares folder ids with their slash, whichever way they came', () => {
        const bare = { ...team, id: 'a' } as ExplorerItem;
        deletions.start(bucket, bare);

        expect(deletions.blocking(bucket, 'a-archive/x.txt')).toBeNull();
        expect(deletions.holding(bucket, 'a')).toBe(bare);
        deletions.end(bucket, bare);
    });

    it('refuses a write that lands at the folder being deleted, from beside it', () => {
        deletions.start(bucket, team);

        expect(deletions.refusalInto(bucket, 'notes.txt', 'team/a.txt')).toBe('team is being deleted. Try again once it has finished.');
        expect(deletions.refusalInto(bucket, 'team')).not.toBeNull();
        expect(deletions.refusalInto(bucket, 'teammate.txt')).toBeNull();
    });

    it('refuses what a running delete covers, and only that', () => {
        deletions.start(bucket, team);

        expect(deletions.refusalFor(bucket, ['notes.txt', 'team/a.txt'])).toBe('team is being deleted. Try again once it has finished.');
        expect(deletions.refusalFor(bucket, ['team-archive/a.txt'])).toBeNull();
        expect(deletions.refusalFor({ ...bucket, rootId: 'other' }, ['team/a.txt'])).toBeNull();
    });
});
