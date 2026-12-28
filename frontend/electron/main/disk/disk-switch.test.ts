import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DISK_SWITCH, diskSwitchOn } from './disk-switch';

describe('the disk switch', () => {
    it('is off in this build, on every platform', () => {
        assert.equal(DISK_SWITCH, false);
        for (const platform of ['win32', 'linux', 'darwin']) {
            assert.equal(diskSwitchOn({ platform, isPackaged: true, env: {} }), false, platform);
            assert.equal(diskSwitchOn({ platform, isPackaged: false, env: {} }), false, platform);
        }
    });

    it('turns on for the tests\' variable in an unpackaged app alone', () => {
        assert.equal(diskSwitchOn({ platform: 'linux', isPackaged: false, env: { SV_DISK_FOR_TESTS: '1' } }), true);
        assert.equal(diskSwitchOn({ platform: 'win32', isPackaged: true, env: { SV_DISK_FOR_TESTS: '1' } }), false);
        assert.equal(diskSwitchOn({ platform: 'linux', isPackaged: false, env: { SV_DISK_FOR_TESTS: 'true' } }), false);
    });

    it('ignores SV_DISK_FOR_TESTS in a packaged app, on every platform', () => {
        for (const platform of ['win32', 'linux', 'darwin']) {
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
