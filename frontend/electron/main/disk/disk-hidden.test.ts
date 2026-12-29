import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { namesOf, windowsHiddenNames } from './disk-hidden';

const utf16 = (text: string) => Buffer.from(text, 'utf16le');

describe('Windows hidden names', () => {
    it('asks cmd once for the hidden and the system names, the folder in quotes', async () => {
        const calls: { file: string; args: string[] }[] = [];
        const names = await windowsHiddenNames(async (file, args) => {
            calls.push({ file, args });
            return utf16('AppData\r\nNTUSER.DAT\r\nNTUSER.DAT\r\n');
        })('C:\\Users\\Me & You');
        assert.equal(calls.length, 1);
        assert.equal(calls[0].file, 'cmd.exe');
        assert.deepEqual(calls[0].args.slice(0, 4), ['/d', '/u', '/v:off', '/c']);
        assert.equal(calls[0].args[4], 'dir /a:h /b "C:\\Users\\Me & You" & dir /a:s /b "C:\\Users\\Me & You"');
        assert.deepEqual([...names], ['appdata', 'ntuser.dat']);
    });

    it('reads names in any script, as UTF-16', () => {
        assert.deepEqual([...namesOf(utf16('\uFEFFЗаметки\r\n日本語\r\n'))], ['заметки', '日本語']);
    });

    it('asks nothing for a path cmd would read otherwise, and answers no names', async () => {
        let asked = 0;
        const hidden = windowsHiddenNames(async () => { asked++; return utf16('x\r\n'); });
        for (const folder of ['C:\\100%PATH%', 'C:\\a"b', '\\\\server\\share', 'relative', 'C:\\a\nb']) {
            assert.equal((await hidden(folder)).size, 0, folder);
        }
        assert.equal(asked, 0);
    });

    it('answers no names where cmd fails', async () => {
        const hidden = windowsHiddenNames(async () => { throw new Error('ENOENT'); });
        assert.equal((await hidden('C:\\Users\\me')).size, 0);
    });
});
