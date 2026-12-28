import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DISK_SWITCH, diskSwitchOn } from './disk-switch';

describe('the disk switch', () => {
    it('is on for Windows alone, packaged or not', () => {
        assert.equal(DISK_SWITCH, true);
        for (const isPackaged of [true, false]) {
            assert.equal(diskSwitchOn({ platform: 'win32', isPackaged, env: {} }), true);
            assert.equal(diskSwitchOn({ platform: 'linux', isPackaged, env: {} }), false);
            assert.equal(diskSwitchOn({ platform: 'darwin', isPackaged, env: {} }), false);
        }
    });

    it('turns on for the tests\' variable in an unpackaged app alone', () => {
        assert.equal(diskSwitchOn({ platform: 'linux', isPackaged: false, env: { SV_DISK_FOR_TESTS: '1' } }), true);
        assert.equal(diskSwitchOn({ platform: 'darwin', isPackaged: true, env: { SV_DISK_FOR_TESTS: '1' } }), false);
        assert.equal(diskSwitchOn({ platform: 'linux', isPackaged: false, env: { SV_DISK_FOR_TESTS: 'true' } }), false);
    });

    it('ignores SV_DISK_FOR_TESTS in a packaged app away from Windows', () => {
        for (const platform of ['linux', 'darwin']) {
            assert.equal(diskSwitchOn({ platform, isPackaged: true, env: { SV_DISK_FOR_TESTS: '1' } }), false, platform);
        }
    });

    it('is off away from Windows with the variable unset, packaged or not', () => {
        for (const platform of ['linux', 'darwin']) {
            for (const isPackaged of [true, false]) {
                assert.equal(diskSwitchOn({ platform, isPackaged, env: {} }), false, `${platform} ${isPackaged}`);
                assert.equal(diskSwitchOn({ platform, isPackaged, env: { SV_DISK_FOR_TESTS: undefined } }), false);
            }
        }
    });
});
