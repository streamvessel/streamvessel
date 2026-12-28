import { DenyPlace, PlacePermission } from './access-level';
import { ConnectionScope } from './connection-scope';
import { renameRefusal } from './rename-refusal';

describe('renameRefusal', () => {
    const here = { name: 'the selected item' };
    const restricted: ConnectionScope = { connectionId: 'c', rootId: 'b', permission: 'READ' } as ConnectionScope;
    const deniedHere: DenyPlace = { name: 'here', preposition: '', unchangeable: 'anything' };
    const item = (permission: PlacePermission | undefined) => ({ id: 'a/x.txt', permission });
    const unrestricted: ConnectionScope = { connectionId: 'c', rootId: 'b' } as ConnectionScope;

    it('allows a full item in a writable folder', () => {
        expect(renameRefusal(unrestricted, { id: 'a/x.txt', permission: 'FULL' }, 'WRITE', here)).toBe('');
    });

    it('refuses an item the caller cannot delete', () => {
        expect(renameRefusal(unrestricted, { id: 'a/x.txt', permission: 'WRITE' }, 'FULL', here))
            .toBe('You have read and write access to the selected item');
    });

    it('refuses an item whose folder the caller cannot write', () => {
        expect(renameRefusal(unrestricted, { id: 'a/x.txt', permission: 'FULL' }, 'READ', here))
            .toBe('You have read only access to the folder it is in');
    });

    it('reads an unknown parent level as the connection maximum', () => {
        expect(renameRefusal(restricted, { id: 'a/x.txt', permission: 'FULL' }, undefined, here))
            .toBe('You have read only access to the folder it is in');
        expect(renameRefusal(unrestricted, { id: 'a/x.txt', permission: 'FULL' }, undefined, here)).toBe('');
    });

    it('reads a null parent level as NONE, not as the connection maximum', () => {
        expect(renameRefusal(unrestricted, { id: 'a/x.txt', permission: 'FULL' }, null, here))
            .toBe('You can browse the folder it is in but not change it');
    });

    it('reads an unknown item level as the connection maximum', () => {
        expect(renameRefusal(restricted, { id: 'a/x.txt' }, 'FULL', here))
            .toBe('You have read only access to the selected item');
    });

    it('refuses the scope root, unscoped and scoped', () => {
        const reason = 'The top folder of a connection cannot be renamed';
        expect(renameRefusal(unrestricted, { id: '', permission: 'FULL' }, 'FULL', here)).toBe(reason);
        const scoped = { ...unrestricted, rootPrefix: 'team' } as ConnectionScope;
        expect(renameRefusal(scoped, { id: 'team/', permission: 'FULL' }, 'FULL', here)).toBe(reason);
        expect(renameRefusal(scoped, { id: 'team/a/', permission: 'FULL' }, 'FULL', here)).toBe('');
    });


    it('allows a rename with full access at the item and write access at its folder', () => {
        expect(renameRefusal(unrestricted, item('FULL'), 'WRITE', deniedHere)).toBe('');
        expect(renameRefusal(unrestricted, item(undefined), undefined, deniedHere)).toBe('');
    });

    it('needs full access at the item, because the old name is deleted', () => {
        expect(renameRefusal(unrestricted, item('WRITE'), 'FULL', deniedHere))
            .toBe('You have read and write access here');
        expect(renameRefusal(unrestricted, item('READ'), 'FULL', deniedHere))
            .toBe('You have read only access here');
        expect(renameRefusal(unrestricted, item('NONE'), 'FULL', deniedHere))
            .toBe('You can browse here but not change anything');
    });

    it('needs write access at the folder it sits in, because the new name is written there', () => {
        expect(renameRefusal(unrestricted, item('FULL'), 'READ', deniedHere))
            .toBe('You have read only access to the folder it is in');
        expect(renameRefusal(unrestricted, item('FULL'), 'NONE', deniedHere))
            .toBe('You can browse the folder it is in but not change it');
    });
});
