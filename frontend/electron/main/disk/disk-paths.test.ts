import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isCanonicalRelPath, locate, pathHolds, placesOf, rootPath } from './disk-paths';

describe('disk ids', () => {
    it('admits forward-slash paths under the root, a folder with its slash, and the root itself', () => {
        for (const ok of ['', 'a.txt', 'Docs/', 'Docs/sub/b.png', 'a b/c d.txt', '...', 'x..y']) {
            assert.equal(isCanonicalRelPath(ok), true, ok);
        }
    });

    it('refuses anything that could name a file a second way or climb out', () => {
        for (const bad of ['..', 'a/../b', '%2e%2e/x', 'a/%2E%2e', '.', 'a/./b', '/a', 'C:/x', 'a:b', 'a\\b',
            'a//b', 'a\0b', 7, null, undefined]) {
            assert.equal(isCanonicalRelPath(bad), false, String(bad));
        }
    });

    it('answers a drive only on Windows, and a place by its id', () => {
        const places = [{ id: 'home', path: '/home/u' }];
        assert.equal(rootPath('drive-c', places, 'win32'), 'C:\\');
        assert.equal(rootPath('drive-c', places, 'linux'), undefined);
        assert.equal(rootPath('drive-cd', places, 'win32'), undefined);
        assert.equal(rootPath('home', places, 'linux'), '/home/u');
        assert.equal(rootPath('documents', places, 'linux'), undefined);
    });

    it('locates an id under its root, and nothing for a bad one', () => {
        const places = [{ id: 'home', path: '/home/u' }];
        assert.equal(locate('home', 'a/b.txt', places, 'linux'), '/home/u/a/b.txt');
        assert.equal(locate('home', '', places, 'linux'), '/home/u');
        assert.equal(locate('home', 'a/../../etc/passwd', places, 'linux'), undefined);
        assert.equal(locate('drive-d', 'x/y.txt', places, 'win32'), 'D:\\x\\y.txt');
    });

    it('leaves out a known folder the system does not name', () => {
        const places = placesOf(name => {
            if (name === 'music') throw new Error('Failed to get path');
            return `/p/${name}`;
        });
        assert.deepEqual(places.map(p => p.id), ['home', 'desktop', 'documents', 'downloads', 'pictures', 'videos']);
    });
});

describe('pathHolds', () => {
    it('holds itself and what lies below it, folding case where Windows does', () => {
        assert.equal(pathHolds('C:\\Users\\ann', 'c:\\users\\ann\\Documents\\Backup', 'win32'), true);
        assert.equal(pathHolds('C:\\Users\\ann\\', 'C:\\Users\\ann', 'win32'), true);
        assert.equal(pathHolds('C:\\', 'C:\\Users', 'win32'), true);
        assert.equal(pathHolds('C:\\Users\\ann', 'C:\\Users\\anna', 'win32'), false);
        assert.equal(pathHolds('D:\\', 'C:\\Users', 'win32'), false);
        assert.equal(pathHolds('/home/u', '/home/U/x', 'linux'), false);
        assert.equal(pathHolds('/home/u', '/home/u/x', 'linux'), true);
        assert.equal(pathHolds('/', '/home', 'linux'), true);
    });
});
