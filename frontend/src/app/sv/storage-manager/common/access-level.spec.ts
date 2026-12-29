import { AccessLevel } from '../service/dto/connection-share';
import {
    carriesHistory, clampHistory, historyBadge, historyLabel, historyOptions, HISTORY_PURGE_CONSEQUENCE,
    canDelete, canWrite, accessSeverity, denialReason, LEVEL_OPTIONS, levelCovers, levelLabel, permissionAt, readRefusal,
    strongerLevel, weakestPermission, weakestPermissionAt, writeOnly,
} from './access-level';
import { accessNameOf, FILE_PERMISSION_PRESETS } from '../../common/service/mcp/mcp-file-permissions';

describe('access-level predicates', () => {

    // [label, level, canWrite, canDelete]
    const CASES: ReadonlyArray<[
        string,
        AccessLevel | undefined,
        boolean,
        boolean
    ]> = [
        ['undefined — local/owned connections are unrestricted', undefined, true, true],
        ['READ', 'READ', false, false],
        ['WRITE', 'WRITE', true, false],
        ['FULL', 'FULL', true, true],
    ];

    CASES.forEach(([name, level, write, del]) => {
        it(`${name}: canWrite=${write}, canDelete=${del}`, () => {
            expect(canWrite(level)).toBe(write);
            expect(canDelete(level)).toBe(del);
        });
    });

    it('maps each level to a tag severity', () => {
        expect(accessSeverity('READ')).toBe('info');
        expect(accessSeverity('WRITE')).toBe('warn');
        expect(accessSeverity('FULL')).toBe('danger');
    });
});

describe('PlacePermission gates', () => {
    it('refuses NONE for both write and delete', () => {
        expect(canWrite('NONE')).toBe(false);
        expect(canDelete('NONE')).toBe(false);
    });

    it('keeps undefined unrestricted — extension, desktop and local connections', () => {
        expect(canWrite(undefined)).toBe(true);
        expect(canDelete(undefined)).toBe(true);
    });

    it('is unchanged for the three grantable levels', () => {
        expect([canWrite('READ'), canWrite('WRITE'), canWrite('FULL')]).toEqual([false, true, true]);
        expect([canDelete('READ'), canDelete('WRITE'), canDelete('FULL')]).toEqual([false, false, true]);
    });
});

describe('permissionAt', () => {
    it('prefers the item level over the connection maximum', () => {
        expect(permissionAt('READ', 'FULL')).toBe('READ');
    });

    it('falls back to the connection maximum when the item has none', () => {
        expect(permissionAt(undefined, 'FULL')).toBe('FULL');
    });

    it('is unrestricted when neither is known', () => {
        expect(permissionAt(undefined, undefined)).toBeUndefined();
    });

    it('treats a leaked null as no answer rather than as unrestricted', () => {
        // A null reaching here means a decode site was missed; it must not read as FULL.
        expect(permissionAt(null as any, 'FULL')).toBe('NONE');
    });

    // Same rule on the fallback: returning the null unchanged makes canWrite say no and
    // denialReason throw on level.toLowerCase().
    it('normalizes a leaked null on the connection maximum too', () => {
        expect(permissionAt(undefined, null as any)).toBe('NONE');
    });
});

describe('weakestPermission', () => {
    it('takes the weakest across a selection', () => {
        expect(weakestPermission(['FULL', 'READ', 'WRITE'])).toBe('READ');
        expect(weakestPermission(['FULL', 'NONE'])).toBe('NONE');
    });

    it('returns the only level for a single item', () => {
        expect(weakestPermission(['WRITE'])).toBe('WRITE');
    });

    it('is unrestricted for an empty selection or all-unknown levels', () => {
        expect(weakestPermission([])).toBeUndefined();
        expect(weakestPermission([undefined, undefined])).toBeUndefined();
    });

    it('lets one known restriction win over unknowns', () => {
        expect(weakestPermission([undefined, 'READ'])).toBe('READ');
    });

    it('counts a leaked null as a denial, like permissionAt does', () => {
        expect(weakestPermission(['FULL', null as any])).toBe('NONE');
    });
});

describe('weakestPermissionAt', () => {

    // The per-item resolution is the whole point: drop it and the level-less row falls out
    // of the minimum, leaving its stronger sibling to answer for the batch.
    it('folds a level-less item in at the connection maximum', () => {
        expect(weakestPermissionAt([{ permission: 'WRITE' }, {}], 'READ')).toBe('READ');
    });

    it('takes the weakest of the levels the items carry', () => {
        expect(weakestPermissionAt([{ permission: 'FULL' }, { permission: 'READ' }], 'FULL'))
            .toBe('READ');
    });

    it('is unrestricted for an empty set', () => {
        expect(weakestPermissionAt([], 'FULL')).toBeUndefined();
    });

    it('is unrestricted when neither the items nor the connection carry a level', () => {
        expect(weakestPermissionAt([{}, {}])).toBeUndefined();
    });

    it('counts a leaked null on an item as a denial', () => {
        expect(weakestPermissionAt([{ permission: 'FULL' }, { permission: null as any }], 'FULL'))
            .toBe('NONE');
    });

    // The drag payload is unknown[], so an element need not be an object at all.
    it('survives a nullish element', () => {
        expect(weakestPermissionAt([null as any, { permission: 'FULL' }], 'READ')).toBe('READ');
    });
});

describe('denialReason', () => {

    it('has nothing to explain at a level that withholds nothing', () => {
        expect(denialReason('FULL', { name: 'invoices' })).toBe('');
    });

    it('says nothing for a connection nobody restricted', () => {
        expect(denialReason(undefined, { name: 'invoices' })).toBe('');
    });

    it('names the level and the place', () => {
        expect(denialReason('READ', { name: 'invoices' }))
            .toBe('You have read only access to invoices');
    });

    // WRITE still withholds delete, so a site gating on both has something to say about it.
    it('explains a write level to a site that also gates deleting', () => {
        expect(denialReason('WRITE', { name: 'invoices' }))
            .toBe('You have read and write access to invoices');
    });

    it('keeps quiet about a write level where only writing is gated', () => {
        expect(denialReason('WRITE', { name: 'this object', needs: ['write'] })).toBe('');
    });

    it('still explains a read level where only writing is gated', () => {
        expect(denialReason('READ', { name: 'this object', needs: ['write'] }))
            .toBe('You have read only access to this object');
    });

    it('spells out a browse-only level rather than calling it access', () => {
        expect(denialReason('NONE', { name: 'invoices' }))
            .toBe('You can browse invoices but not change it');
    });

    it('takes the site own verb for a place that is one object', () => {
        expect(denialReason('NONE', { name: 'this object', verb: 'view' }))
            .toBe('You can view this object but not change it');
    });

    it('takes the plural for a place that is a batch', () => {
        expect(denialReason('NONE', { name: 'the selected items', unchangeable: 'anything' }))
            .toBe('You can browse the selected items but not change anything');
    });

    // The two siblings go out of their way to normalize a leaked null; this one would have
    // thrown on null.toLowerCase(). Unreachable while every caller launders through
    // permissionAt, which is exactly the guarantee a future caller can drop.
    it('counts a leaked null as browse-only, like its siblings do', () => {
        expect(denialReason(null as any, { name: 'invoices' }))
            .toBe('You can browse invoices but not change it');
    });

    // 'to here' is not English, and the item menu is the site that says it.
    it('drops the preposition for an adverbial place', () => {
        expect(denialReason('READ', { name: 'here', preposition: '' }))
            .toBe('You have read only access here');
        expect(denialReason('NONE', { name: 'here', preposition: '', unchangeable: 'anything' }))
            .toBe('You can browse here but not change anything');
    });
});

describe('one access vocabulary', () => {
    it('names a person’s level with the words of the AI app preset that allows the same', () => {
        const preset = (id: string) => FILE_PERMISSION_PRESETS.find(p => p.id === id)!.label;
        expect((['READ', 'WRITE_ONLY', 'WRITE', 'FULL'] as const).map(level => levelLabel(level)))
            .toEqual(['read-only', 'write-only', 'read-and-write', 'full'].map(preset));
        expect(LEVEL_OPTIONS.map(option => option.label)).toEqual(['Read only', 'Read and write', 'Full', 'Upload only']);
    });

    it('names a key by its preset, or Custom for permissions chosen one by one', () => {
        expect(accessNameOf({ filePermissions: ['LIST', 'OPEN'], scope: null })).toBe('Read only');
        expect(accessNameOf({ filePermissions: ['WRITE'], scope: null })).toBe('Upload only');
        expect(accessNameOf({ filePermissions: [], scope: 'FULL' })).toBe('Full');
        expect(accessNameOf({ filePermissions: ['LIST', 'REPLACE_AND_DELETE'], scope: null })).toBe('Custom');
    });
});

describe('Upload only', () => {
    it('adds files but reads, replaces and deletes nothing', () => {
        expect(canWrite('WRITE_ONLY')).toBe(true);
        expect(canDelete('WRITE_ONLY')).toBe(false);
        expect(writeOnly('WRITE_ONLY')).toBe(true);
        expect(writeOnly('READ')).toBe(false);
        expect(writeOnly(undefined)).toBe(false);
    });

    it('sits beside Read only, not above or below it', () => {
        expect(levelCovers('READ', 'WRITE_ONLY')).toBe(false);
        expect(levelCovers('WRITE_ONLY', 'READ')).toBe(false);
        expect(levelCovers('WRITE', 'WRITE_ONLY')).toBe(true);
        expect(levelCovers('WRITE_ONLY', 'WRITE')).toBe(false);
        expect(levelCovers('FULL', 'WRITE_ONLY')).toBe(true);
    });

    it('makes Read and write beside Read only, as the backend counts it', () => {
        expect(strongerLevel('READ', 'WRITE_ONLY')).toBe('WRITE');
        expect(strongerLevel('WRITE_ONLY', 'WRITE_ONLY')).toBe('WRITE_ONLY');
        expect(strongerLevel('WRITE_ONLY', 'FULL')).toBe('FULL');
    });

    it('shares no right with Read only, so a selection over both is held at nothing', () => {
        expect(weakestPermission(['READ', 'WRITE_ONLY'])).toBe('NONE');
        expect(weakestPermission(['WRITE', 'WRITE_ONLY'])).toBe('WRITE_ONLY');
        expect(weakestPermission(['FULL', 'READ', 'WRITE'])).toBe('READ');
    });

    it('says why a reading action is greyed, and nothing elsewhere', () => {
        expect(readRefusal('WRITE_ONLY')).toBe('You have upload only access here');
        expect(readRefusal('WRITE_ONLY', 'drop')).toBe('You have upload only access to drop');
        expect(readRefusal('READ')).toBe('');
        expect(readRefusal(undefined)).toBe('');
    });

    it('explains an upload refusal nowhere, since it may add files', () => {
        expect(denialReason('WRITE_ONLY', { name: 'drop', needs: ['write'] })).toBe('');
        expect(denialReason('WRITE_ONLY', { name: 'drop', needs: ['delete'] })).toBe('You have upload only access to drop');
    });
});

describe('share history choices', () => {
    const values = (level: AccessLevel) => historyOptions(level).map(option => option.value);

    it('offers each level only the history it can hold', () => {
        expect(values('WRITE_ONLY')).toEqual(['NONE']);
        expect(values('READ')).toEqual(['NONE', 'SEE']);
        expect(values('WRITE')).toEqual(['NONE', 'SEE']);
        expect(values('FULL')).toEqual(['NONE', 'SEE', 'PURGE']);
    });

    it('says restore only where the level can write it back', () => {
        expect(historyOptions('READ').map(option => option.label)).toEqual(['No history', 'See old versions']);
        expect(historyOptions('FULL').map(option => option.label))
            .toEqual(['No history', 'See and restore old versions', 'Also delete versions for good']);
        expect(historyLabel('WRITE', 'SEE')).toBe('See and restore old versions');
    });

    it('says in the open list that deleting for good cannot be undone', () => {
        expect(historyOptions('FULL').map(option => option.detail))
            .toEqual([undefined, undefined, 'Cannot be undone. Each delete shows in Activity.']);
    });

    it('lowers history with the level, as the backend does', () => {
        expect(clampHistory('WRITE', 'PURGE')).toBe('SEE');
        expect(clampHistory('READ', 'PURGE')).toBe('SEE');
        expect(clampHistory('WRITE_ONLY', 'SEE')).toBe('NONE');
        expect(clampHistory('WRITE_ONLY', 'PURGE')).toBe('NONE');
        expect(clampHistory('FULL', 'PURGE')).toBe('PURGE');
        expect(clampHistory('READ', 'SEE')).toBe('SEE');
        expect(clampHistory('FULL', undefined)).toBe('NONE');
    });

    it('names the Activity log in the purge consequence', () => {
        expect(HISTORY_PURGE_CONSEQUENCE).toContain('for good');
        expect(HISTORY_PURGE_CONSEQUENCE).toContain('Activity');
    });

    it('badges only a share that holds history', () => {
        expect(historyBadge('NONE')).toBeNull();
        expect(historyBadge(undefined)).toBeNull();
        expect(historyBadge('SEE')).toEqual({ label: 'History', severity: 'info' });
        expect(historyBadge('PURGE')).toEqual({ label: 'History, delete for good', severity: 'danger' });
    });

    it('tells an older backend, which leaves history out, from one that sends it', () => {
        expect(carriesHistory([])).toBe(false);
        expect(carriesHistory([{}])).toBe(false);
        expect(carriesHistory([{}, { history: 'NONE' }])).toBe(true);
    });
});
