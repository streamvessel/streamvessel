import { archiveDisplayPath, archiveEntryId, archiveKindOf, loneFileName, archiveNameOf, archiveRootId, archiveSegmentLabel, isArchivePath, isArchiveRootId, isArchiveRootSegment, splitArchivePath, } from './archive-path';

describe('archive-path', () => {

    it('names the formats it can browse, and nothing else', () => {
        expect(archiveKindOf('a.zip')).toBe('zip');
        expect(archiveKindOf('Lib.JAR')).toBe('zip');
        expect(archiveKindOf('backup.tar')).toBe('tar');
        expect(archiveKindOf('backup.tar.gz')).toBe('tgz');
        expect(archiveKindOf('backup.TGZ')).toBe('tgz');
        // Zips underneath, but opening one means opening the document.
        expect(archiveKindOf('report.docx')).toBeUndefined();
        expect(archiveKindOf('notes.txt.gz')).toBe('gz');
        expect(archiveKindOf('.gz')).toBeUndefined();
        expect(archiveKindOf('zip')).toBeUndefined();
        expect(archiveKindOf('backup.tar.zst')).toBe('tzst');
        expect(archiveKindOf('backup.TZST')).toBe('tzst');
        expect(archiveKindOf('archive_143201.1234.x.json.zst')).toBe('zst');
        expect(archiveKindOf('.zst')).toBeUndefined();
    });

    // gunzip and unzstd name what they write after the archive.
    it('names the one file a .gz or .zst holds', () => {
        expect(loneFileName('dump.sql.gz')).toBe('dump.sql');
        expect(loneFileName('A.GZ')).toBe('A');
        expect(loneFileName('events.json.zst')).toBe('events.json');
    });

    it('splits an id at the archive it passes through', () => {
        expect(splitArchivePath('dir/a.zip!/x/y.txt')).toEqual({ archiveKey: 'dir/a.zip', entryPath: 'x/y.txt' });
        expect(splitArchivePath(archiveRootId('dir/a.zip'))).toEqual({ archiveKey: 'dir/a.zip', entryPath: '' });
        expect(archiveEntryId('a.tar', 'b/')).toBe('a.tar!/b/');
    });

    it('reads a separator after a name that is not an archive as part of a plain key', () => {
        expect(splitArchivePath('wow!/a.zip')).toBeUndefined();
        expect(splitArchivePath('wow!/a.zip!/b')).toEqual({ archiveKey: 'wow!/a.zip', entryPath: 'b' });
        expect(isArchivePath('dir/a.zip')).toBe(false);
        expect(isArchivePath('dir/')).toBe(false);
    });

    it('splits at the first archive, so a nested one is just an entry', () => {
        expect(splitArchivePath('a.zip!/b.zip!/c')).toEqual({ archiveKey: 'a.zip', entryPath: 'b.zip!/c' });
    });

    it('drops the separator mark from an archive segment for display', () => {
        expect(archiveSegmentLabel('a.zip!')).toBe('a.zip');
        expect(archiveSegmentLabel('wow!')).toBe('wow!');
        expect(archiveSegmentLabel('docs')).toBe('docs');
    });

    it('shows a path into an archive as a step, never as its id syntax', () => {
        expect(archiveDisplayPath('dir/a.zip!/x/y.txt')).toBe('dir/a.zip › x/y.txt');
        expect(archiveDisplayPath('a.tar.gz!/etl_job.py')).toBe('a.tar.gz › etl_job.py');
        // The root is the archive itself, with no dangling step.
        expect(archiveDisplayPath('dir/a.zip!/')).toBe('dir/a.zip');
        // A second separator is part of the entry's path, as splitArchivePath reads it.
        expect(archiveDisplayPath('a.zip!/b.zip!/c')).toBe('a.zip › b.zip!/c');
        expect(archiveDisplayPath('dir/wow!/plain.txt')).toBe('dir/wow!/plain.txt');
        expect(archiveDisplayPath('')).toBe('');
    });

    it('names the archive an id lies inside, and recognises its root segment', () => {
        expect(archiveNameOf('logs/2024/a.zip!/x.txt')).toBe('a.zip');
        expect(archiveNameOf('a.zip!/')).toBe('a.zip');
        expect(archiveNameOf('logs/a.zip')).toBeUndefined();
        expect(isArchiveRootSegment('a.zip!')).toBe(true);
        expect(isArchiveRootSegment('wow!')).toBe(false);
        expect(isArchiveRootSegment('a.zip')).toBe(false);
        expect(isArchiveRootId('dir/a.zip!/')).toBe(true);
        expect(isArchiveRootId('dir/a.zip!/docs/')).toBe(false);
        expect(isArchiveRootId('dir/')).toBe(false);
    });
});
