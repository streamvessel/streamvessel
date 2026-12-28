import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { BinLimits, binOf, driveOf, dwordOf, guidOf, notTaken, tooBig, UNKNOWN_LIMIT_BYTES, verdictOf } from './recycle-bin';

const TOO_BIG = tooBig('win32');

const MB = 1024 * 1024;
const file = (size: number | undefined, throughLink = false) => ({ path: 'C:\\a', kind: 'file' as const, size, throughLink });

describe('verdictOf', () => {
    it('trashes a file below the volume\'s maximum and refuses one at or above it', () => {
        assert.deepEqual(verdictOf(file(MB - 1), { maxBytes: MB }), { trash: true });
        assert.deepEqual(verdictOf(file(MB), { maxBytes: MB }), { trash: false, reason: TOO_BIG });
    });

    it('fails closed where the maximum is unknown: only files under the bound', () => {
        assert.deepEqual(verdictOf(file(UNKNOWN_LIMIT_BYTES - 1), {}), { trash: true });
        assert.equal(verdictOf(file(UNKNOWN_LIMIT_BYTES), {}).trash, false);
        assert.equal(verdictOf(file(undefined), { maxBytes: 1000 * MB }).trash, false);
    });

    it('trashes nothing through a link, whose volume and bin may be another, a folder neither', () => {
        assert.equal(verdictOf(file(100 * MB, true), { maxBytes: 1000 * MB }).trash, false);
        assert.equal(verdictOf(file(1, true), { maxBytes: 1000 * MB }).trash, false);
        assert.equal(verdictOf({ path: 'C:\\l\\d', kind: 'folder', throughLink: true }, {}).trash, false);
    });

    it('names the bin as each system does', () => {
        assert.equal(binOf('win32'), 'the Recycle Bin');
        assert.equal(binOf('linux'), 'the Trash');
        assert.equal(notTaken('darwin'), 'The Trash did not take it.');
        assert.deepEqual(verdictOf(file(undefined), { maxBytes: Infinity }, 'linux'), { trash: false, reason: 'The Trash cannot take this.' });
    });

    it('refuses everything on a volume that deletes rather than keeps, and always tries a folder elsewhere', () => {
        assert.equal(verdictOf(file(1), { nuke: true, maxBytes: 1000 * MB }).trash, false);
        assert.equal(verdictOf({ path: 'C:\\d', kind: 'folder' }, { nuke: true }).trash, false);
        assert.deepEqual(verdictOf({ path: 'C:\\d', kind: 'folder' }, {}), { trash: true });
    });
});

describe('reading the bin\'s settings', () => {
    const MOUNTVOL = '    \\\\?\\Volume{0e9a0b3c-1111-4222-8333-444455556666}\\\r\n';
    const REG = [
        'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\BitBucket\\Volume\\{0e9a0b3c-1111-4222-8333-444455556666}',
        '    MaxCapacity    REG_DWORD    0x3e8',
        '    NukeOnDelete    REG_DWORD    0x0',
        '',
    ].join('\r\n');

    it('parses the volume GUID, the values and the drive', () => {
        assert.equal(guidOf(MOUNTVOL), '{0e9a0b3c-1111-4222-8333-444455556666}');
        assert.equal(guidOf('The parameter is incorrect.'), undefined);
        assert.equal(dwordOf(REG, 'MaxCapacity'), 1000);
        assert.equal(dwordOf(REG, 'NukeOnDelete'), 0);
        assert.equal(dwordOf(REG, 'Missing'), undefined);
        assert.equal(driveOf('d:\\x\\y.txt'), 'D:\\');
        assert.equal(driveOf('\\\\server\\share\\y.txt'), undefined);
    });

    it('reads each volume once per batch, and knows no limit under Group Policy', async () => {
        const runs: string[] = [];
        const run = async (program: string, args: string[]) => {
            runs.push(`${program} ${args.join(' ')}`);
            if (program === 'mountvol') return MOUNTVOL;
            if (args[1].includes('Policies')) return '';
            return REG;
        };
        const limits = new BinLimits(run, 'win32');
        assert.deepEqual(await limits.limitFor('C:\\a.txt'), { maxBytes: 1000 * MB });
        await limits.limitFor('c:\\b\\c.txt');
        assert.equal(runs.filter(r => r.startsWith('mountvol')).length, 1);
        // A share or a device path: no bin this reads.
        assert.deepEqual(await limits.limitFor('\\\\server\\share\\a'), { nuke: true });

        // Sized by policy: the volume's maximum is not its own, but its "delete at once" still holds.
        const governed = new BinLimits(async (program, args) =>
            args[1]?.includes('Policies') ? '    RecycleBinSize    REG_DWORD    0x5\r\n' : program === 'mountvol' ? MOUNTVOL : REG, 'win32');
        assert.deepEqual(await governed.limitFor('C:\\a.txt'), {});
        const governedNuke = new BinLimits(async (program, args) =>
            args[1]?.includes('Policies') ? '    RecycleBinSize    REG_DWORD    0x5\r\n'
                : program === 'mountvol' ? MOUNTVOL : REG.replace('NukeOnDelete    REG_DWORD    0x0', 'NukeOnDelete    REG_DWORD    0x1'), 'win32');
        assert.deepEqual(await governedNuke.limitFor('C:\\a.txt'), { nuke: true });

        // Turned off by policy: nothing goes to the bin, a folder included.
        const off = new BinLimits(async (program, args) =>
            args[1]?.includes('Policies') ? '    NoRecycleFiles    REG_DWORD    0x1\r\n' : program === 'mountvol' ? MOUNTVOL : REG, 'win32');
        assert.deepEqual(await off.limitFor('C:\\a.txt'), { nuke: true });
    });

    it('takes a bin it cannot read to delete, and a key that is not there to set nothing', async () => {
        const failing = new BinLimits(async () => { throw new Error('denied'); }, 'win32');
        assert.deepEqual(await failing.limitFor('C:\\a.txt'), { nuke: true });
        // `reg query` exits 1 for a key that is not there: no policy, and a volume at its defaults.
        const notThere = Object.assign(new Error('not there'), { code: 1 });
        const fresh = new BinLimits(async program => { if (program === 'mountvol') return MOUNTVOL; throw notThere; }, 'win32');
        assert.deepEqual(await fresh.limitFor('C:\\a.txt'), {});
        // A policy key that timed out may set a size: the volume's own maximum is not used.
        const timedOut = Object.assign(new Error('timed out'), { killed: true, signal: 'SIGTERM' });
        const slow = new BinLimits(async (program, args) => {
            if (args[1]?.includes('HKLM')) throw timedOut;
            if (args[1]?.includes('Policies')) throw notThere;
            return program === 'mountvol' ? MOUNTVOL : REG;
        }, 'win32');
        assert.deepEqual(await slow.limitFor('C:\\a.txt'), {});
    });

    it('holds nothing back off Windows, where the Trash moves or refuses and never deletes', async () => {
        assert.deepEqual(await new BinLimits(async () => REG, 'linux').limitFor('/home/a'), { maxBytes: Infinity });
    });
});
