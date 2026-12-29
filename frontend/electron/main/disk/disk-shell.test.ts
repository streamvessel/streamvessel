import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { deleteForGood, DiskShellDeps, trashOrAsk } from './disk-shell';
import { GONE, TrashVerdict } from './recycle-bin';

/** A shell whose bin takes what `takes` names, and a disk that answers `remove` as `removes` says. */
function shell(options: {
    verdicts: TrashVerdict[];
    takes?: (file: string) => boolean;
    gone?: (file: string) => boolean;
    removes?: (file: string) => string | undefined;
    answer?: number;
}): DiskShellDeps & { asked: string[]; removed: string[] } {
    const asked: string[] = [];
    const removed: string[] = [];
    return {
        asked, removed, platform: 'win32',
        trashItem: async file => { if (!(options.takes?.(file) ?? true)) throw new Error('refused'); },
        ask: async opts => { asked.push(`${opts.message} | ${opts.detail}`); return { response: options.answer ?? 1 }; },
        openPath: async () => '',
        binCheck: async () => options.verdicts,
        exists: async file => !(options.gone?.(file) ?? false),
        remove: async paths => { removed.push(...paths); return paths.map(file => options.removes?.(file)); },
    };
}

describe('trashOrAsk', () => {
    const big: TrashVerdict = { trash: false, reason: 'Too big for the Recycle Bin, or this drive has none.' };

    it('asks once, naming the item, and keeps it as the person chose', async () => {
        const deps = shell({ verdicts: [big] });
        assert.deepEqual(await trashOrAsk(['C:\\d\\big.iso'], deps),
            [{ outcome: 'kept', reason: big.reason, declined: true }]);
        assert.deepEqual(deps.asked, ['Delete big.iso permanently? | It cannot go to the Recycle Bin, so it cannot be restored.']);
        assert.deepEqual(deps.removed, []);
    });

    it('answers each permanent delete on its own: one in use stays, the others go', async () => {
        const deps = shell({ verdicts: [{ trash: true }, big, big], answer: 0, removes: file => file.endsWith('locked.iso') ? 'It is in use, or you may not delete it.' : undefined });
        assert.deepEqual(await trashOrAsk(['C:\\a.txt', 'C:\\locked.iso', 'C:\\big.iso'], deps), [
            { outcome: 'trashed' },
            { outcome: 'kept', reason: 'It is in use, or you may not delete it.' },
            { outcome: 'deleted' },
        ]);
        assert.deepEqual(deps.removed, ['C:\\locked.iso', 'C:\\big.iso']);
    });

    it('says the bin did not take what trashItem refused, and asks nothing about what is gone since', async () => {
        const deps = shell({ verdicts: [{ trash: true }, { trash: true }], takes: () => false, gone: file => file.endsWith('gone.txt') });
        assert.deepEqual(await trashOrAsk(['C:\\held.txt', 'C:\\gone.txt'], deps), [
            { outcome: 'kept', reason: 'The Recycle Bin did not take it.', declined: true },
            { outcome: 'kept', reason: GONE },
        ]);
        assert.deepEqual(deps.asked, ['Delete held.txt permanently? | It cannot go to the Recycle Bin, so it cannot be restored.']);
    });

    it('lists the names of several in one dialog, and calls it the Trash off Windows', async () => {
        const deps = { ...shell({ verdicts: [big, big] }), platform: 'linux' };
        await trashOrAsk(['/h/a.iso', '/h/b.iso'], deps);
        assert.deepEqual(deps.asked, ['Delete 2 items permanently? | They cannot go to the Trash, so they cannot be restored.\n\na.iso\nb.iso']);
    });
});

describe('deleteForGood', () => {
    it('asks before anything goes, and deletes nothing on Keep', async () => {
        const deps = shell({ verdicts: [{ trash: true }] });
        assert.deepEqual(await deleteForGood(['C:\\d\\a.txt'], deps),
            [{ outcome: 'kept', reason: 'Nothing was deleted.', declined: true }]);
        assert.deepEqual(deps.asked, ['Delete a.txt permanently? | It will not go to the Recycle Bin, so it cannot be restored.']);
        assert.deepEqual(deps.removed, []);
    });

    it('never tries the bin, and answers each file on its own', async () => {
        const deps = shell({ verdicts: [], answer: 0, takes: () => assert.fail('the bin was tried'),
            removes: file => file.endsWith('locked.txt') ? 'It is in use, or you may not delete it.' : undefined });
        assert.deepEqual(await deleteForGood(['C:\\a.txt', 'C:\\locked.txt'], deps),
            [{ outcome: 'deleted' }, { outcome: 'kept', reason: 'It is in use, or you may not delete it.' }]);
        assert.deepEqual(deps.removed, ['C:\\a.txt', 'C:\\locked.txt']);
    });
});
