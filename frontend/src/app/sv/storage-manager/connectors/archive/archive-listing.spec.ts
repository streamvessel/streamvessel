import { buildArchiveIndex } from '../../common/archive/archive-index';
import { splitArchivePath } from '../../common/archive/archive-path';
import { archiveItem, archiveListing } from './archive-listing';

describe('archiveItem', () => {
    const when = '2024-05-17T13:30:00.000Z';
    const index = buildArchiveIndex('zip', [
        { path: 'docs/', isFolder: true, size: 0, lastModified: when },
        { path: 'docs/readme.txt', isFolder: false, size: 18, lastModified: when },
    ]);
    const at = (id: string) => archiveItem('b', splitArchivePath(id)!, index);

    it('answers a file with the object its folder\'s listing holds', () => {
        const listed = archiveListing('b', splitArchivePath('team/a.zip!/docs/')!, index)
            .find(o => o.key === 'team/a.zip!/docs/readme.txt');
        expect(at('team/a.zip!/docs/readme.txt')).toEqual(listed);
    });

    // A folder's time comes from its own entry in the archive, as the listing reads it.
    it('answers a folder written with or without its slash, with its own entry\'s time', () => {
        const listed = archiveListing('b', splitArchivePath('team/a.zip!/')!, index)
            .find(o => o.key === 'team/a.zip!/docs/');
        expect(listed.lastModified).toBe(when);
        expect(at('team/a.zip!/docs')).toEqual(listed);
        expect(at('team/a.zip!/docs/')).toEqual(listed);
    });

    it('answers undefined for the root and for a path the archive does not hold', () => {
        expect(at('team/a.zip!/')).toBeUndefined();
        expect(at('team/a.zip!/nope.txt')).toBeUndefined();
    });
});
