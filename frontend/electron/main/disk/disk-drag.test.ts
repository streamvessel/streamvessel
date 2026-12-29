import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DragIcon, ICON_WAIT_MS, PLAIN_ICON_SIZE, plainIconBitmap, startOsDrag } from './disk-drag';

class Icon implements DragIcon {
    constructor(readonly name: string, private empty = false) { }
    isEmpty(): boolean { return this.empty; }
}

function contents(destroyed = false) {
    const started: { file: string; files?: string[]; icon: Icon }[] = [];
    return { started, isDestroyed: () => destroyed, startDrag: (item: { file: string; files?: string[]; icon: Icon }) => { started.push(item); } };
}

const plain = new Icon('plain');

describe('startOsDrag', () => {
    it('drags every file, with the OS\'s icon for the first', async () => {
        const page = contents();
        await startOsDrag(page, ['/h/a.txt', '/h/Docs'], { fileIcon: async file => new Icon(file), plainIcon: () => plain });
        assert.equal(page.started.length, 1);
        assert.equal(page.started[0].file, '/h/a.txt');
        assert.deepEqual(page.started[0].files, ['/h/a.txt', '/h/Docs']);
        assert.equal(page.started[0].icon.name, '/h/a.txt');
    });

    it('drags with a plain icon when the OS gives none, an empty one, or none in time', async () => {
        for (const fileIcon of [
            async (): Promise<Icon> => { throw new Error('no icon'); },
            async () => new Icon('empty', true),
            () => new Promise<Icon>(resolve => setTimeout(() => resolve(new Icon('late')), ICON_WAIT_MS * 4)),
        ]) {
            const page = contents();
            await startOsDrag(page, ['/h/a.txt'], { fileIcon, plainIcon: () => plain });
            assert.equal(page.started[0].icon, plain);
        }
    });

    it('starts nothing from a page that went, or for no file', async () => {
        const gone = contents(true);
        await startOsDrag(gone, ['/h/a.txt'], { fileIcon: async file => new Icon(file), plainIcon: () => plain });
        const none = contents();
        await startOsDrag(none, [], { fileIcon: async file => new Icon(file), plainIcon: () => plain });
        assert.equal(gone.started.length + none.started.length, 0);
    });

    it('makes a plain icon Electron accepts: four bytes a pixel, none of it blank', () => {
        const bitmap = plainIconBitmap();
        assert.equal(bitmap.length, PLAIN_ICON_SIZE * PLAIN_ICON_SIZE * 4);
        assert.ok(bitmap.some(byte => byte !== 0));
    });
});
