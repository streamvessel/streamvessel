import { ObjectVersion } from '../../service/dto/object-version';
import { formatBytes } from '../../common/format-bytes';
import {
    purgeConfirmation,
    actionsFor, ageOf, dayLabel, historyRows, historySize, openingRow, restoreConfirmation, statusTag, undoable, unversionedNotice, versionName, versionNames,
} from './version-history-model';

const NOW = new Date('2026-12-21T15:00:00');
const version = (versionId: string, lastModified: string, extra: Partial<ObjectVersion> = {}): ObjectVersion =>
    ({ key: 'notes.txt', versionId, latest: false, deleteMarker: false, lastModified, size: 100, ...extra });

describe('the Version history model', () => {

    it('heads each day\'s first row with Today, Yesterday or the date', () => {
        const rows = historyRows([
            version('v3', '2026-12-21T14:00:00', { latest: true }),
            version('v2', '2026-12-21T09:00:00'),
            version('v1', '2026-12-20T09:00:00'),
            version('v0', '2026-11-02T09:00:00'),
        ], NOW, new Map(), 'en-GB');

        expect(rows.map(row => row.day)).toEqual(['Today', undefined, 'Yesterday', '2 Nov 2026']);
        expect(rows[0].current).toBe(true);
    });

    it('says how each version changed the size, against the version below it', () => {
        const rows = historyRows([
            version('v2', '2026-12-21T14:00:00', { latest: true, size: 1124 }),
            version('v1', '2026-12-21T09:00:00', { size: 100 }),
        ], NOW);

        expect(rows[0].sizeChange).toBe(`+${formatBytes(1024)}`);
        expect(rows[1].sizeChange).toBeUndefined();
    });

    it('notes the version from before versioning, an unusual storage class and a restore', () => {
        const rows = historyRows([
            version('v3', '2026-12-21T14:00:00', { latest: true }),
            version('v2', '2026-12-21T10:00:00', { storageClass: 'STANDARD_IA' }),
            version('null', '2026-12-20T10:00:00'),
        ], NOW, new Map([['v3', '21 Dec 2026, 09:00']]));

        expect(rows.map(row => row.note)).toEqual(['Restored from 21 Dec 2026, 09:00', 'STANDARD_IA', 'Saved while versioning was off']);
    });

    it('keeps a restored version\'s storage class beside its reason', () => {
        const rows = historyRows([
            version('v3', '2026-12-21T14:00:00', { latest: true, storageClass: 'STANDARD_IA' }),
            version('v2', '2026-12-21T10:00:00', { storageClass: 'STANDARD_IA' }),
        ], NOW, new Map([['v3', '21 Dec 2026, 10:00:00']]));

        expect(rows[0].note).toBe('Restored from 21 Dec 2026, 10:00:00 · STANDARD_IA');
    });

    it('says a null version above a versioned save was written while suspended', () => {
        const rows = historyRows([
            version('null', '2026-12-21T14:00:00', { latest: true }),
            version('v1', '2026-12-21T10:00:00'),
        ], NOW);

        expect(rows[0].note).toBe('Saved while versioning was suspended');
    });

    it('shows seconds on rows saved in the same minute, and minutes elsewhere', () => {
        const rows = historyRows([
            version('v3', '2026-12-21T14:00:40', { latest: true }),
            version('v2', '2026-12-21T14:00:12'),
            version('v1', '2026-12-21T10:00:00'),
        ], NOW, new Map(), 'en-GB');

        expect(rows.map(row => row.time)).toEqual(['14:00:40', '14:00:12', '10:00']);
    });

    it('names a version to the second, and adds a short id where another shares the second', () => {
        const a = version('3HL4kqtJlcpXroDTDmJ', '2026-12-21T14:00:12');
        const b = version('aQ9zLmN0', '2026-12-21T14:00:12');
        const c = version('v1', '2026-12-21T10:00:00');

        expect(versionName(c, [a, b, c], 'en-GB')).toBe('21 Dec 2026, 10:00:00');
        expect(versionName(a, [a, b, c], 'en-GB')).toBe('21 Dec 2026, 14:00:12 (3HL4kqtJ…)');
        expect(versionName(b, [a, b, c], 'en-GB')).toBe('21 Dec 2026, 14:00:12 (aQ9zLmN0)');
    });

    it('names every version of a list at once as versionName names each', () => {
        const a = version('3HL4kqtJlcpXroDTDmJ', '2026-12-21T14:00:12');
        const b = version('aQ9zLmN0', '2026-12-21T14:00:12');
        const c = version('v1', '2026-12-21T10:00:00');
        const marker = version('m1', '2026-12-21T10:00:00', { deleteMarker: true });
        const undated = version('u1', '');
        const all = [a, b, c, marker, undated];

        expect(versionNames(all, 'en-GB')).toEqual(all.map(each => versionName(each, all, 'en-GB')));
    });

    it('notes a version with the same content as the one below it, after a restore', () => {
        const rows = historyRows([
            version('v3', '2026-12-21T14:00:00', { latest: true, etag: '"e1"' }),
            version('v2', '2026-12-21T10:00:00', { etag: 'e1' }),
            version('v1', '2026-12-20T10:00:00', { etag: '"e1"' }),
        ], NOW, new Map([['v3', '20 Dec 2026, 10:00']]));

        expect(rows.map(row => row.note)).toEqual(['Restored from 20 Dec 2026, 10:00', 'Same content', undefined]);
    });

    it('totals what the old versions take up, leaving out the current file and deletions', () => {
        expect(historySize([
            version('v3', '2026-12-21T14:00:00', { latest: true, size: 500 }),
            version('m1', '2026-12-21T12:00:00', { deleteMarker: true, size: undefined }),
            version('v2', '2026-12-21T10:00:00', { size: 300 }),
            version('v1', '2026-12-20T10:00:00', { size: 200 }),
        ])).toBe(500);
        expect(historySize([version('m2', '2026-12-21T14:00:00', { latest: true, deleteMarker: true })])).toBe(0);
    });

    it('opens on the newest version below the current file', () => {
        const rows = historyRows([
            version('v3', '2026-12-21T14:00:00', { latest: true }),
            version('m1', '2026-12-21T13:00:00', { deleteMarker: true }),
            version('v2', '2026-12-21T12:00:00'),
        ], NOW);

        expect(openingRow(rows).version.versionId).toBe('v2');
    });

    it('offers restore on an older version only, and nothing on a deletion or an archived class', () => {
        const [current, older, archived, deletion] = historyRows([
            version('v3', '2026-12-21T14:00:00', { latest: true }),
            version('v2', '2026-12-21T12:00:00'),
            version('v1', '2026-12-21T11:00:00', { storageClass: 'GLACIER' }),
            version('m1', '2026-12-21T10:00:00', { deleteMarker: true }),
        ], NOW);

        expect(actionsFor(current)).toEqual({ restore: false, read: true, explanation: 'This is the file as it is now.' });
        expect(actionsFor(older)).toEqual({ restore: true, read: true, purge: true });
        expect(actionsFor(archived).restore).toBe(false);
        expect(actionsFor(archived).read).toBe(false);
        expect(actionsFor(archived).purge).toBe(true);
        expect(actionsFor(deletion).read).toBe(false);
        expect(actionsFor(deletion).purge).toBeFalsy();
        expect(actionsFor(deletion).undelete).toBeFalsy();
    });

    it('never offers Delete version on the current file, even in an archive class', () => {
        const [current, older] = historyRows([
            version('v2', '2026-12-21T14:00:00', { latest: true, storageClass: 'GLACIER' }),
            version('v1', '2026-12-21T12:00:00', { storageClass: 'DEEP_ARCHIVE' }),
        ], NOW);

        expect(actionsFor(current).purge).toBe(false);
        expect(actionsFor(current).read).toBe(false);
        expect(actionsFor(older).purge).toBe(true);
    });

    it('offers Undo deletion on the deletion on top, and Delete version never on the current file', () => {
        const [marker, below] = historyRows([
            version('m2', '2026-12-21T14:00:00', { latest: true, deleteMarker: true }),
            version('v1', '2026-12-21T12:00:00'),
        ], NOW);

        expect(actionsFor(marker)).toEqual(expect.objectContaining({ undelete: true, restore: false, read: false }));
        expect(actionsFor(marker).purge).toBeFalsy();
        expect(actionsFor(below)).toEqual({ restore: true, read: true, purge: true });
    });

    it('says what Delete version frees, and that it cannot be undone', () => {
        const old = version('v1', '2026-12-21T09:00:00', { size: 2048 });
        const text = purgeConfirmation(old, 'notes.txt');
        expect(text).toMatch(/^Delete the .+ version of notes\.txt forever\?/);
        expect(text).toContain(`It frees ${formatBytes(2048)}.`);
        expect(text).toContain('It cannot be restored afterwards.');
    });

    it('says a suspended bucket\'s restore keeps no copy of the current file, and then offers no Undo', () => {
        const older = version('v1', '2026-12-21T09:00:00');
        const current = version('null', '2026-12-21T14:00:00', { latest: true });

        expect(restoreConfirmation(older, current, 'SUSPENDED', 'notes.txt')).toContain('will be replaced and not kept');
        expect(restoreConfirmation(older, version('v3', '2026-12-21T14:00:00'), 'ON', 'notes.txt'))
            .toContain('the current one stays in the history');
        expect(undoable('null')).toBe(false);
        expect(undoable(undefined)).toBe(false);
        expect(undoable('v3')).toBe(true);
    });

    describe('on Azure, which does not say whether an account keeps versions', () => {
        const older = version('2026-12-21T09:00:00.1234567Z', '2026-12-21T09:00:00');
        const unversioned = version('null', '2026-12-21T14:00:00', { latest: true });

        it('warns that a current file with no version id may be replaced for good', () => {
            expect(restoreConfirmation(older, unversioned, 'NOT_REPORTED', 'notes.txt')).toContain('may be replaced and not kept');
            expect(restoreConfirmation(older, version('2026-12-21T14:00:00.0000000Z', '2026-12-21T14:00:00'), 'NOT_REPORTED', 'notes.txt'))
                .toContain('the current one stays in the history');
        });

        it('says why a file has no old versions, and who can change that', () => {
            expect(unversionedNotice([unversioned], true, true)).toContain('Azure portal, under Data protection');
            expect(unversionedNotice([unversioned], true, false)).toContain('The owner can turn versioning on');
            expect(unversionedNotice([unversioned, older], true, true)).toContain('Versions kept before are still here');
            expect(unversionedNotice([{ ...older, latest: true }], true, true)).toBeNull();
            expect(unversionedNotice([], true, true)).toBeNull();
        });

        it('says soft delete may keep a deleted version, and promises no freed space', () => {
            const text = purgeConfirmation(older, 'notes.txt', [], undefined, 'NOT_REPORTED');
            expect(text).toContain('If blob soft delete is on');
            expect(text).not.toContain('frees');
        });

        it('tells two saves of one second apart, notes a tier only where it is not Hot, and never says suspended', () => {
            const twin = version('2026-12-21T09:00:00.7654321Z', '2026-12-21T09:00:00');
            expect(versionName(older, [older, twin])).toContain('(.1234567)');
            const notes = historyRows([unversioned, { ...twin, storageClass: 'Hot' }, { ...older, storageClass: 'Cool' }],
                NOW, new Map(), undefined, 'NOT_REPORTED').map(row => row.note);
            expect(notes).toEqual(['Saved while versioning was off', undefined, 'Cool']);
            expect(actionsFor(historyRows([unversioned, { ...older, storageClass: 'Archive' }], NOW)[1]).restore).toBe(false);
        });
    });

    it('says how big a large version is before restoring it', () => {
        const current = version('v3', '2026-12-21T14:00:00', { latest: true });

        expect(restoreConfirmation(version('v1', '2026-12-21T09:00:00', { size: 5_852_000_000 }), current, 'ON', 'big.bin'))
            .toContain(`It is ${formatBytes(5_852_000_000)}, so the copy can take several minutes.`);
        expect(restoreConfirmation(version('v1', '2026-12-21T09:00:00'), current, 'ON', 'notes.txt')).not.toContain('several minutes');
    });

    it('names its days and ages for people', () => {
        expect(dayLabel(new Date('2026-12-21T00:01:00'), NOW)).toBe('Today');
        expect(ageOf(new Date('2026-12-21T14:55:00'), NOW)).toBe('5 minutes ago');
        expect(ageOf(new Date('2026-12-18T15:00:00'), NOW)).toBe('3 days ago');
        expect(statusTag('NOT_SUPPORTED')).toBeNull();
        expect(statusTag('SUSPENDED')).toEqual({ label: 'SUSPENDED', tone: 'warn' });
    });
});
