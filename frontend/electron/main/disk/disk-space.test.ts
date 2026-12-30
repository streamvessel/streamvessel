import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import os from 'os';
import { DriveSpace } from './disk-space';

describe('DriveSpace', () => {
    it('reads each drive in turn, and calls an unreadable or odd answer unknown', async () => {
        const read: string[] = [];
        const space = new DriveSpace(async at => {
            read.push(at);
            if (at === 'B:\\') throw Object.assign(new Error('not ready'), { code: 'ENOTREADY' });
            if (at === 'E:\\') return { free: 5, total: 0 };
            return { free: 10, total: 100 };
        }, 50);
        assert.deepEqual(await space.of(['A:\\', 'B:\\', 'C:\\', 'E:\\']),
            [{ free: 10, total: 100 }, null, { free: 10, total: 100 }, null]);
        assert.deepEqual(read, ['A:\\', 'B:\\', 'C:\\', 'E:\\']);
    });

    it('stops at a drive that does not answer, and asks it no more until it does', async () => {
        let release: () => void = () => undefined;
        const read: string[] = [];
        const space = new DriveSpace(at => {
            read.push(at);
            // Z: hangs on its first read alone, as a network drive that wakes up.
            if (at === 'Z:\\' && read.filter(asked => asked === at).length === 1) {
                return new Promise(resolve => { release = () => resolve({ free: 1, total: 2 }); });
            }
            return Promise.resolve({ free: 1, total: 2 });
        }, 20);
        assert.deepEqual(await space.of(['C:\\', 'Z:\\', 'D:\\']), [{ free: 1, total: 2 }, null, null]);
        // Still held: a second call does not start another read of it, nor of what comes after.
        assert.deepEqual(await space.of(['C:\\', 'Z:\\', 'D:\\']), [{ free: 1, total: 2 }, null, null]);
        assert.deepEqual(read, ['C:\\', 'Z:\\', 'C:\\']);

        release();
        await new Promise(resolve => setTimeout(resolve, 0));
        assert.deepEqual(await space.of(['Z:\\', 'D:\\']), [{ free: 1, total: 2 }, { free: 1, total: 2 }]);
    });

    it('reads a real volume with statfs', async () => {
        const [here] = await new DriveSpace().of([os.tmpdir()]);
        assert.ok(here && here.total > 0 && here.free <= here.total);
    });
});
