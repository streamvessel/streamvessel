import { ExplorerItem } from '../../common/explorer-item';
import { checkFolderName } from './folder-name';

describe('checkFolderName', () => {
    const row = (name: string, isFolder: boolean): ExplorerItem => ({
        id: `a/${name}${isFolder ? '/' : ''}`, parentId: 'a/', displayPath: '', name, isFolder, extension: '',
    });
    const siblings = [row('reports', true), row('notes.txt', false)];

    it('accepts a new name', () => {
        expect(checkFolderName('photos', 'a/', siblings, true)).toEqual({ ok: true, message: '' });
    });

    it('refuses an empty name and a path', () => {
        expect(checkFolderName('', 'a/', siblings, true)).toEqual({ ok: false, message: 'Enter a name.' });
        expect(checkFolderName('x/y', 'a/', siblings, true).message).toBe('A name cannot contain /.');
        expect(checkFolderName('x/', 'a/', siblings, true).ok).toBe(false);
    });

    it('refuses a name with surrounding spaces, and . or ..', () => {
        expect(checkFolderName(' x', 'a/', [], true).ok).toBe(false);
        expect(checkFolderName('..', 'a/', [], true).ok).toBe(false);
    });

    it('names the folder already there, so the dialog can open it', () => {
        const check = checkFolderName('reports', 'a/', siblings, true);

        expect(check.ok).toBe(false);
        expect(check.message).toBe('A folder with this name already exists.');
        expect(check.existing).toBe(siblings[0]);
    });

    it('refuses a file\'s name without offering to open it', () => {
        const check = checkFolderName('notes.txt', 'a/', siblings, true);

        expect(check).toEqual({ ok: false, message: 'A file with this name already exists.' });
    });

    it('offers the folder when a file of the same name sits beside it, as S3 allows', () => {
        const both = [row('reports', false), row('reports', true)];

        expect(checkFolderName('reports', 'a/', both, true).existing).toBe(both[1]);
    });

    it('matches case exactly, as S3 does', () => {
        expect(checkFolderName('Reports', 'a/', siblings, true).ok).toBe(true);
    });

    it('limits the key to 1024 bytes on S3 only', () => {
        const name = 'x'.repeat(1022);
        expect(checkFolderName(name, 'a/', [], true).message).toBe('That name makes the path longer than S3 allows.');
        expect(checkFolderName(name, 'a/', [], false).ok).toBe(true);
        expect(checkFolderName('x'.repeat(1021), 'a/', [], true).ok).toBe(true);
    });
});
