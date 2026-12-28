import { checkNewName, MAX_S3_KEY_BYTES, renamedId, renamedItem, selectionEnd } from './rename-name';
import { ExplorerItem, parentOf } from '../../common/explorer-item';
import { ConnectionScope } from '../../common/connection-scope';

function item(id: string): ExplorerItem {
    const isFolder = id.endsWith('/');
    return {
        id, parentId: parentOf(id), displayPath: id,
        name: id.replace(/\/$/, '').split('/').pop()!,
        isFolder, extension: '',
    };
}

describe('checkNewName', () => {
    const file = item('a/old.txt');

    it('asks for a name when there is none', () => {
        expect(checkNewName('', file, true)).toEqual({ ok: false, message: 'Enter a name.' });
    });

    it('refuses leading or trailing whitespace', () => {
        for (const name of [' new.txt', 'new.txt ', '   ', '\tnew.txt']) {
            expect(checkNewName(name, file, true), JSON.stringify(name)).toEqual({ ok: false, message: 'A name cannot start or end with a space.' });
        }
    });

    it('refuses a slash but allows a backslash', () => {
        expect(checkNewName('a/b', file, true))
            .toEqual({ ok: false, message: 'A name cannot contain /.' });
        expect(checkNewName('a\\b', file, true)).toEqual({ ok: true, message: '' });
    });

    it('refuses . and ..', () => {
        expect(checkNewName('.', file, true)).toEqual({ ok: false, message: 'A name cannot be . or ..' });
        expect(checkNewName('..', file, true)).toEqual({ ok: false, message: 'A name cannot be . or ..' });
    });

    it('keeps Rename off for the current name without saying anything', () => {
        expect(checkNewName('old.txt', file, true)).toEqual({ ok: false, message: '' });
    });

    it('accepts a different name', () => {
        expect(checkNewName('new.txt', file, true)).toEqual({ ok: true, message: '' });
    });

    it('holds the whole S3 key, not the name, to 1024 bytes', () => {
        expect(MAX_S3_KEY_BYTES).toBe(1024);
        expect(checkNewName('x'.repeat(1022), file, true).ok).toBe(true);
        expect(checkNewName('x'.repeat(1023), file, true))
            .toEqual({ ok: false, message: 'That name makes the path longer than S3 allows.' });
    });

    it('counts UTF-8 bytes, not characters', () => {
        const top = item('old.txt');
        expect(checkNewName('é'.repeat(512), top, true).ok).toBe(true);
        expect(checkNewName('é'.repeat(513), top, true).ok).toBe(false);
    });

    it('counts a folder by its prefix, trailing slash included', () => {
        const folder = item('old/');
        expect(checkNewName('x'.repeat(1023), folder, true).ok).toBe(true);
        expect(checkNewName('x'.repeat(1024), folder, true).ok).toBe(false);
    });

    it('applies no byte limit where the storage has none', () => {
        expect(checkNewName('x'.repeat(2000), file, false)).toEqual({ ok: true, message: '' });
    });
});

describe('selectionEnd', () => {
    it('stops before the last dot of a file name', () => {
        expect(selectionEnd('report.pdf', false)).toBe(6);
        expect(selectionEnd('archive.tar.gz', false)).toBe(11);
        expect(selectionEnd('.config.json', false)).toBe(7);
    });

    it('takes the whole name when there is no extension to keep', () => {
        expect(selectionEnd('.env', false)).toBe(4);
        expect(selectionEnd('README', false)).toBe(6);
    });

    it('takes the whole name of a folder', () => {
        expect(selectionEnd('photos.2024', true)).toBe(11);
    });
});

describe('renamedId and renamedItem', () => {
    it('keeps the item in its folder', () => {
        expect(renamedId(item('a/old.txt'), 'new.txt')).toBe('a/new.txt');
        expect(renamedId(item('a/old/'), 'new')).toBe('a/new/');
        expect(renamedId(item('old.txt'), 'new.txt')).toBe('new.txt');
    });

    it('describes the renamed item in the scope it is shown in', () => {
        const scoped: ConnectionScope = { connectionId: 'c', rootId: 'b', rootPrefix: 'team/' };
        const renamed = renamedItem(scoped, item('team/a/old.txt'), 'new.md');

        expect(renamed.id).toBe('team/a/new.md');
        expect(renamed.parentId).toBe('team/a/');
        expect(renamed.name).toBe('new.md');
        expect(renamed.displayPath).toBe('a/new.md');
        expect(renamed.extension).toBe('md');
    });
});
