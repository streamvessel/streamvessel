import { ObjectVersion } from '../service/dto/object-version';
import { deletedListingPage, versionCursorOf, versionCursorToken } from './deleted-listing';

const entry = (key: string, versionId: string, latest: boolean, deleteMarker = false, size = 10): ObjectVersion => ({
    key, versionId, latest, deleteMarker, ...(deleteMarker ? {} : { size }),
    lastModified: '2026-12-21T10:00:00Z',
});

describe('deletedListingPage', () => {
    it('lists one row per key from its latest entry, a deleted one sized as its newest version', () => {
        const page = deletedListingPage('b', {
            entries: [
                entry('docs/a.txt', 'a2', true), entry('docs/a.txt', 'a1', false),
                entry('docs/gone.txt', 'm1', true, true), entry('docs/gone.txt', 'g2', false, false, 42),
                entry('docs/gone.txt', 'g1', false, false, 7),
            ],
            folders: ['docs/old/'],
        });

        expect(page.files).toEqual([
            { bucket: 'b', key: 'docs/a.txt', size: 10, lastModified: '2026-12-21T10:00:00Z' },
            { bucket: 'b', key: 'docs/gone.txt', size: 42, lastModified: '2026-12-21T10:00:00Z', deleted: true },
            { bucket: 'b', key: 'docs/old/' },
        ]);
        expect(page.nextContinuationToken).toBeUndefined();
    });

    it('carries what the caller may do at each file, so a read-only folder\'s rows stay read-only', () => {
        const page = deletedListingPage('b', {
            entries: [
                { ...entry('read/gone.txt', 'm1', true, true), permission: 'READ', history: 'SEE' },
                { ...entry('full/a.txt', 'a1', true), permission: 'FULL', history: 'PURGE' },
            ],
            folders: [],
        });

        expect(page.files.map(file => [file.key, file.permission, file.history])).toEqual([
            ['read/gone.txt', 'READ', 'SEE'],
            ['full/a.txt', 'FULL', 'PURGE'],
        ]);
    });

    it('keeps only folders, deleted folder markers included, when asked for folders only', () => {
        const page = deletedListingPage('b', {
            entries: [entry('docs/a.txt', 'a1', true), entry('docs/gone/', 'm1', true, true)],
            folders: ['docs/old/'],
        }, true);

        expect(page.files.map(file => file.key)).toEqual(['docs/gone/', 'docs/old/']);
    });

    it('collapses a key whose versions run on into the next page, so it is listed once', () => {
        const first = deletedListingPage('b', {
            entries: [entry('a.txt', 'a3', true), entry('a.txt', 'a2', false)],
            folders: [],
            next: { keyMarker: 'a.txt', versionIdMarker: 'a2' },
        });
        const second = deletedListingPage('b', {
            entries: [entry('a.txt', 'a1', false), entry('b.txt', 'm', true, true)],
            folders: [],
        });

        expect(first.files.map(file => file.key)).toEqual(['a.txt']);
        expect(second.files.map(file => file.key)).toEqual(['b.txt']);
        expect(second.files[0].deleted).toBe(true);
        // Its versions are on a page not read here: the size is left out, shown blank, not 0.
        expect(second.files[0].size).toBeUndefined();
        expect('size' in second.files[0]).toBe(false);
    });

    it('hands back the cursor as a page token and reads it again', () => {
        const page = deletedListingPage('b', { entries: [], folders: [], next: { keyMarker: 'k', versionIdMarker: 'v' } });
        expect(versionCursorOf(page.nextContinuationToken)).toEqual({ keyMarker: 'k', versionIdMarker: 'v' });
        expect(versionCursorOf(versionCursorToken({ keyMarker: 'k' }))).toEqual({ keyMarker: 'k' });
        expect(versionCursorOf(undefined)).toBeUndefined();
    });
});
