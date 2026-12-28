import { buildBreadcrumb, mapListing, scopeRootLabel } from './explorer-mappers';
import { S3Object } from '../../service/dto/s3-object';
import { ConnectionScope } from '../../common/connection-scope';
import { parentOf } from '../../common/explorer-item';

const UNSCOPED: ConnectionScope = { connectionId: 'c', rootId: 'my-bucket' };
const SCOPED: ConnectionScope = { connectionId: 'c', rootId: 'my-bucket', rootPrefix: 'team/docs/' };

describe('mapListing — scoped connections', () => {

    it('strips the scope root so row keys stay scope-relative', () => {
        const { rows } = mapListing('a', [
            { bucket: 'b', key: 'team/docs/a/notes.txt', size: 1, lastModified: 'x' },
            { bucket: 'b', key: 'team/docs/a/sub/' } as S3Object,
        ], SCOPED);
        expect(rows.map(r => r.displayPath)).toEqual(['a/notes.txt', 'a/sub/']);
        expect(rows.map(r => r.name)).toEqual(['notes.txt', 'sub']);
    });

    it('skips the scope root itself when listing the top level', () => {
        const { rows } = mapListing('', [
            { bucket: 'b', key: 'team/docs/' } as S3Object,
            { bucket: 'b', key: 'team/docs/a/' } as S3Object,
        ], SCOPED);
        expect(rows.map(r => r.displayPath)).toEqual(['a/']);
    });

    // The breadcrumb spells out the whole location, including the part the connection
    // is pinned above. Those leading segments exist so the path reads as a real
    // s3:// URI; navigating to them would escape the scope, so they are not navigable.
    it('shows the bucket and the fixed path ahead of the scope root', () => {
        expect(buildBreadcrumb(SCOPED, 'a/b').map(s => s.label))
            .toEqual(['my-bucket', 'team', 'docs', 'a', 'b']);
    });

    it('makes everything above the scope root inert, and the scope root itself navigable', () => {
        expect(buildBreadcrumb(SCOPED, 'a/b').map(s => s.navigable))
            .toEqual([false, false, true, true, true]);
    });

    it('still spells out the fixed path when sitting at the scope root', () => {
        expect(buildBreadcrumb(SCOPED, '')).toEqual([
            { label: 'my-bucket', prefix: '', id: '', navigable: false },
            { label: 'team', prefix: '', id: 'team/', navigable: false },
            { label: 'docs', prefix: '', id: 'team/docs/', navigable: true },
        ]);
    });

    it('gives every segment the id of the folder it stands for, above the scope root as well', () => {
        expect(buildBreadcrumb(SCOPED, 'a/b').map(s => s.id))
            .toEqual(['', 'team/', 'team/docs/', 'team/docs/a/', 'team/docs/a/b/']);
    });

    it('roots the breadcrumb at the bucket when unscoped, and keeps it navigable', () => {
        expect(buildBreadcrumb(UNSCOPED, 'a/b')[0])
            .toEqual({ label: 'my-bucket', prefix: '', id: '', navigable: true });
    });

    // With no fixed path under it, the bucket root is inside the scope — so a
    // bucket-only scope behaves exactly like an unscoped connection here.
    it('keeps a bucket-only scope navigable at the bucket', () => {
        const bucketOnly: ConnectionScope = { connectionId: 'c', rootId: 'my-bucket', rootPrefix: '' };
        expect(buildBreadcrumb(bucketOnly, 'a')).toEqual([
            { label: 'my-bucket', prefix: '', id: '', navigable: true },
            { label: 'a', prefix: 'a', id: 'a/', navigable: true },
        ]);
    });

    it('keeps the descendant segments scope-relative', () => {
        expect(buildBreadcrumb(SCOPED, 'a/b').map(s => s.prefix)).toEqual(['', '', '', 'a', 'a/b']);
    });

    // An empty path component is a real S3 prefix, not a typo: `team//docs/` and
    // `team/docs/` address different places. bucketPathValidator allows any prefix
    // character but backslash and null, and normalizeBucketPath preserves the run, so
    // a breadcrumb that collapses it claims the user is somewhere they are not.
    it('preserves empty components in the fixed scope path', () => {
        const doubled: ConnectionScope = {
            connectionId: 'c', rootId: 'my-bucket', rootPrefix: 'team//docs/',
        };
        expect(buildBreadcrumb(doubled, '').map(s => s.label))
            .toEqual(['my-bucket', 'team', '', 'docs']);
        expect(buildBreadcrumb(doubled, '').map(s => s.navigable))
            .toEqual([false, false, false, true]);
    });

    // Worse than a display bug: the accumulated prefix is what a click navigates to,
    // so collapsing an empty component here sends the user to a different prefix.
    it('accumulates descendant prefixes without collapsing empty components', () => {
        expect(buildBreadcrumb(UNSCOPED, 'a//b').map(s => s.prefix))
            .toEqual(['', 'a', 'a/', 'a//b']);
    });

    // Emitting a prefix is only half the job — it has to name the same place when it
    // comes back in. A display path has no terminator slash (navigation never adds
    // one), so trimming a trailing slash on the way back would re-render `a/` as plain
    // `a` and quietly move the user up a level.
    it('emits a descendant prefix that round-trips through buildBreadcrumb', () => {
        const empty = buildBreadcrumb(UNSCOPED, 'a//b')[2];
        expect(empty.label).toBe('');
        expect(empty.prefix).toBe('a/');

        expect(buildBreadcrumb(UNSCOPED, empty.prefix).map(s => s.label))
            .toEqual(['my-bucket', 'a', '']);
    });

    // The scope root keeps the opposite convention: a trailing slash terminates rather
    // than adding an empty component. scopeParts branches because nothing guarantees one.
    it('treats the trailing slash of a scope root as a terminator, not a component', () => {
        const sd: ConnectionScope = { connectionId: 'c', rootId: 'my-bucket', rootPrefix: 'team/' };
        expect(buildBreadcrumb(sd, '').map(s => s.label)).toEqual(['my-bucket', 'team']);
    });
});

describe('explorer-mappers', () => {
    describe('mapListing rows', () => {
        it('maps files and folders for the bucket root', () => {
            const objects: S3Object[] = [
                { bucket: 'b', key: 'recordings/' } as S3Object,
                { bucket: 'b', key: 'notes.txt', size: 12, lastModified: '2026-05-01T00:00:00Z' },
            ];
            const { rows } = mapListing('', objects);
            expect(rows).toEqual([
                { id: 'recordings/', parentId: parentOf('recordings/'), displayPath: 'recordings/', name: 'recordings', isFolder: true, extension: '', permission: undefined },
                { id: 'notes.txt', parentId: parentOf('notes.txt'), displayPath: 'notes.txt', name: 'notes.txt', isFolder: false, extension: 'txt', size: 12, lastModified: '2026-05-01T00:00:00Z', permission: undefined },
            ]);
        });

        it('strips the current prefix from names within a folder', () => {
            const objects: S3Object[] = [
                { bucket: 'b', key: 'recordings/2026-05/' } as S3Object,
                { bucket: 'b', key: 'recordings/clip.mp4', size: 99, lastModified: 'x' },
            ];
            const { rows } = mapListing('recordings', objects);
            expect(rows[0]).toEqual({ id: 'recordings/2026-05/', parentId: parentOf('recordings/2026-05/'), displayPath: 'recordings/2026-05/', name: '2026-05', isFolder: true, extension: '', permission: undefined });
            expect(rows[1]).toEqual({ id: 'recordings/clip.mp4', parentId: parentOf('recordings/clip.mp4'), displayPath: 'recordings/clip.mp4', name: 'clip.mp4', isFolder: false, extension: 'mp4', size: 99, lastModified: 'x', permission: undefined });
        });

        it('drops the folder self-marker (object equal to the prefix)', () => {
            const objects: S3Object[] = [{ bucket: 'b', key: 'recordings/' } as S3Object];
            expect(mapListing('recordings', objects).rows).toEqual([]);
        });
    });

    describe('buildBreadcrumb', () => {
        it('roots at the bucket and accumulates folder prefixes', () => {
            expect(buildBreadcrumb(UNSCOPED, 'recordings/2026-05')).toEqual([
                { label: 'my-bucket', prefix: '', id: '', navigable: true },
                { label: 'recordings', prefix: 'recordings', id: 'recordings/', navigable: true },
                { label: '2026-05', prefix: 'recordings/2026-05', id: 'recordings/2026-05/', navigable: true },
            ]);
        });

        it('returns just the bucket at root, still navigable', () => {
            expect(buildBreadcrumb(UNSCOPED, ''))
                .toEqual([{ label: 'my-bucket', prefix: '', id: '', navigable: true }]);
        });

        it('marks the segment that steps into an archive, named without its id syntax', () => {
            expect(buildBreadcrumb(UNSCOPED, 'archives/bundle.zip!/etl')).toEqual([
                { label: 'my-bucket', prefix: '', id: '', navigable: true },
                { label: 'archives', prefix: 'archives', id: 'archives/', navigable: true },
                { label: 'bundle.zip', prefix: 'archives/bundle.zip!', id: 'archives/bundle.zip!/', navigable: true, archive: true },
                { label: 'etl', prefix: 'archives/bundle.zip!/etl', id: 'archives/bundle.zip!/etl/', navigable: true },
            ]);
            // A `!` after a name that is no archive is just part of a folder's name.
            expect(buildBreadcrumb(UNSCOPED, 'wow!').pop()).toEqual({ label: 'wow!', prefix: 'wow!', id: 'wow!/', navigable: true });
        });
    });
});

describe('mapListing permission carry', () => {
    it('carries the stamped level onto both files and folders', () => {
        const { rows } = mapListing('', [
            { bucket: 'b', key: 'invoices/', size: 0, lastModified: 'x', permission: 'READ' },
            { bucket: 'b', key: 'note.txt', size: 3, lastModified: 'x', permission: 'FULL' },
        ] as any);
        expect(rows.map(r => [r.name, r.permission]))
            .toEqual([['invoices', 'READ'], ['note.txt', 'FULL']]);
    });
});

describe('mapListing folder level', () => {

    it('reads the level off the marker object it keeps out of the rows', () => {
        expect(mapListing('recordings', [
            { bucket: 'b', key: 'recordings/', size: 0, lastModified: 'x', permission: 'READ' },
            { bucket: 'b', key: 'recordings/clip.mp4', size: 9, lastModified: 'x', permission: 'FULL' },
        ]).folderPermission).toBe('READ');
    });

    it('answers undefined when the listing carries no marker', () => {
        expect(mapListing('recordings', [
            { bucket: 'b', key: 'recordings/clip.mp4', size: 9, lastModified: 'x', permission: 'FULL' },
        ]).folderPermission).toBeUndefined();
    });

    // A listing that carries no self-row leaves the folder unanswered — still reachable
    // at a bucket root, e.g. a folder that exists only because keys sit under it has no
    // marker.
    it('leaves the bucket root unanswered when the listing carries no self-row', () => {
        expect(mapListing('', [
            { bucket: 'b', key: 'invoices/', size: 0, lastModified: 'x', permission: 'READ' },
        ]).folderPermission).toBeUndefined();
    });

    // The backend supplies a row for the listed prefix itself, so a bucket root now
    // answers too — its key is the empty string.
    it('reads a bucket root off the row for the listed prefix', () => {
        const { rows, folderPermission } = mapListing('', [
            { bucket: 'b', key: '', permission: 'READ' } as any,
            { bucket: 'b', key: 'invoices/', size: 0, lastModified: 'x', permission: 'READ' } as any,
        ]);
        expect(folderPermission).toBe('READ');
        expect(rows.map(r => r.name)).toEqual(['invoices']);
    });

    // The scope root DOES have a marker: the object at the scope's own prefix.
    it('reads the scope root off its own marker', () => {
        expect(mapListing('', [
            { bucket: 'b', key: 'team/docs/', size: 0, lastModified: 'x', permission: 'WRITE' },
            { bucket: 'b', key: 'team/docs/a/', size: 0, lastModified: 'x', permission: 'FULL' },
        ], SCOPED).folderPermission).toBe('WRITE');
    });

    it('reads a nested folder of a scoped connection off its own marker', () => {
        expect(mapListing('reports', [
            { bucket: 'b', key: 'team/docs/reports/', size: 0, lastModified: 'x', permission: 'NONE' },
            { bucket: 'b', key: 'team/docs/reports/q1.txt', size: 4, lastModified: 'x' },
        ], SCOPED).folderPermission).toBe('NONE');
    });

    // A prefixed listing cannot return two rows that both resolve to an empty name, but
    // find() took the first and one pass could just as easily keep the last. Pinned so the
    // single walk is provably the same answer.
    it('keeps the first marker when a listing somehow carries two', () => {
        expect(mapListing('recordings', [
            { bucket: 'b', key: 'recordings/', size: 0, lastModified: 'x', permission: 'READ' },
            { bucket: 'b', key: 'recordings/', size: 0, lastModified: 'x', permission: 'FULL' },
        ] as any).folderPermission).toBe('READ');
    });

    // The marker is stamped like every other row; an unstamped one says nothing.
    it('answers undefined when the marker carries no level', () => {
        expect(mapListing('recordings', [
            { bucket: 'b', key: 'recordings/' } as S3Object,
        ]).folderPermission).toBeUndefined();
    });
});

describe('mapListing identity fields, scoped', () => {

    it('sets id and parentId absolute, displayPath scope-relative', () => {
        const { rows } = mapListing('reports', [
            { bucket: 'b', key: 'team/docs/reports/q1.txt', size: 10, lastModified: 'x' },
        ], SCOPED);

        expect(rows.length).toBe(1);
        expect(rows[0].id).toBe('team/docs/reports/q1.txt');
        expect(rows[0].displayPath).toBe('reports/q1.txt');
        expect(rows[0].parentId).toBe('team/docs/reports/');
    });

    it('gives a top-level file the scope root as its parentId', () => {
        const { rows } = mapListing('', [
            { bucket: 'b', key: 'team/docs/readme.md', size: 1, lastModified: 'x' },
        ], SCOPED);

        expect(rows[0].id).toBe('team/docs/readme.md');
        expect(rows[0].parentId).toBe('team/docs/');
    });

    it('gives a folder its own id and its parent as parentId', () => {
        const { rows } = mapListing('', [
            { bucket: 'b', key: 'team/docs/reports/' } as S3Object,
        ], SCOPED);

        expect(rows[0].id).toBe('team/docs/reports/');
        expect(rows[0].parentId).toBe('team/docs/');
        expect(rows[0].displayPath).toBe('reports/');
    });
});

describe('scopeRootLabel', () => {
    it('calls an unscoped root by its id', () => {
        expect(scopeRootLabel({ connectionId: 'c', rootId: 'bucket' })).toBe('bucket');
    });

    it('calls a root by its name where it has one', () => {
        expect(scopeRootLabel({ connectionId: 'c', rootId: '1oYjDQGYb4Y65', rootName: 'Recordings' }))
            .toBe('Recordings');
    });

    it('prefers the scope folder to the root name', () => {
        expect(scopeRootLabel({ connectionId: 'c', rootId: 'b', rootPrefix: 'team/docs/', rootName: 'x' }))
            .toBe('docs');
    });
});
