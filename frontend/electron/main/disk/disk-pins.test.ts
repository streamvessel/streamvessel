import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DiskPins, isPinId, isPinnablePath, MAX_PINS, PinsFiles, pinName } from './disk-pins';

function memory(initial?: string): PinsFiles & { text?: string } {
    const files: PinsFiles & { text?: string } = {
        text: initial,
        read: () => files.text,
        write: (_file, text) => { files.text = text; },
    };
    return files;
}

describe('disk pins', () => {
    it('takes a drive path or a share on Windows, never a device path, a relative one or one that climbs', () => {
        assert.equal(isPinnablePath('D:\\Projects', 'win32'), true);
        assert.equal(isPinnablePath('\\\\nas\\team\\shared', 'win32'), true);
        assert.equal(isPinnablePath('\\\\nas\\team', 'win32'), true);
        assert.equal(isPinnablePath('\\\\?\\C:\\Windows', 'win32'), false);
        assert.equal(isPinnablePath('\\\\.\\PhysicalDrive0', 'win32'), false);
        assert.equal(isPinnablePath('\\\\nas', 'win32'), false);
        assert.equal(isPinnablePath('Projects', 'win32'), false);
        assert.equal(isPinnablePath('D:\\a\\..\\b', 'win32'), false);
        assert.equal(isPinnablePath('/home/u/site', 'linux'), true);
        assert.equal(isPinnablePath('site', 'linux'), false);
        assert.equal(isPinnablePath('/a/../b', 'linux'), false);
        assert.equal(isPinnablePath('/a\0b', 'linux'), false);
    });

    it('names a pin by its folder, and a drive or share root by the root', () => {
        assert.equal(pinName('D:\\Projects\\Site\\', 'win32'), 'Site');
        assert.equal(pinName('\\\\nas\\team\\shared', 'win32'), 'shared');
        assert.equal(pinName('D:\\', 'win32'), 'D:\\');
        assert.equal(pinName('/home/u/site', 'linux'), 'site');
    });

    it('keeps its pins in its own file, gives each an id that is no path, and answers a folder pinned twice with its pin', () => {
        const files = memory();
        const pins = new DiskPins('/data/disk-pins.json', 'win32', files);
        const pin = pins.add('D:\\Projects');
        assert.equal(isPinId(pin.id), true);
        assert.deepEqual(pins.add('d:\\projects\\'), pin);
        assert.deepEqual(new DiskPins('/data/disk-pins.json', 'win32', files).places(), [{ id: pin.id, path: 'D:\\Projects' }]);
        assert.equal(pins.remove(pin.id), true);
        assert.equal(pins.remove(pin.id), false);
        assert.deepEqual(new DiskPins('/data/disk-pins.json', 'win32', files).list(), []);
    });

    it('drops what the file holds that it would not add, and reads a broken file as none', () => {
        const good = { id: 'pin-abcdefghij', path: 'D:\\Projects' };
        const files = memory(JSON.stringify([good, { id: 'home', path: 'C:\\' }, { id: 'pin-0123456789', path: '\\\\?\\C:\\' }, null]));
        assert.deepEqual(new DiskPins('/f', 'win32', files).places(), [good]);
        assert.deepEqual(new DiskPins('/f', 'win32', memory('{not json')).places(), []);
    });

    it('refuses a folder it would not resolve, and more than its limit', () => {
        const pins = new DiskPins('/f', 'linux', memory());
        assert.throws(() => pins.add('relative'), /cannot be pinned/);
        for (let i = 0; i < MAX_PINS; i++) pins.add(`/data/${i}`);
        assert.throws(() => pins.add('/data/one-more'), /At most/);
    });
});
