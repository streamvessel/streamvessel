import { fileIconClass } from './file-icon';
import { FileKind, fileTypeOf } from './file-types';

describe('fileIconClass()', () => {

    // A representative name per kind, and the glyph it gets.
    const BY_KIND: Array<[
        FileKind,
        string,
        string
    ]> = [
        ['image', 'photos/shot.PNG', 'pi-image'],
        ['video', 'clips/intro.ogv', 'pi-video'],
        ['audio', 'music/track.opus', 'pi-volume-up'],
        ['pdf', 'docs/report.pdf', 'pi-file-pdf'],
        ['code', 'src/main.py', 'pi-code'],
        ['text', 'notes/readme.md', 'pi-align-left'],
        ['spreadsheet', 'exports/q3.xlsx', 'pi-table'],
        ['document', 'invoices/template.docx', 'sv-icon-file-text'],
        ['presentation', 'decks/q3.pptx', 'pi-desktop'],
        ['archive', 'backup/site.zip', 'pi-box'],
        ['font', 'fonts/Inter.woff2', 'sv-icon-type'],
        ['binary', 'bin/tool.exe', 'sv-icon-binary'],
    ];

    BY_KIND.forEach(([kind, name, glyph]) => {
        it(`gives ${kind} (${name}) its own icon`, () => {
            expect(fileTypeOf(undefined, name)?.kind, 'the table agrees on the kind').toBe(kind);
            expect(fileIconClass(name).split(' ')).toContain(glyph);
        });
    });

    it('gives every kind a different icon', () => {
        const glyphs = BY_KIND.map(([, name]) => fileIconClass(name));
        expect(new Set(glyphs).size).toBe(BY_KIND.length);
    });

    // The disagreements users saw: the list said one thing and View did another.
    it('agrees with the type table where the old map did not', () => {
        expect(fileIconClass('a.flac')).toContain('pi-volume-up');
        expect(fileIconClass('a.aac')).toContain('pi-volume-up');
        expect(fileIconClass('a.mkv')).toContain('pi-video');
        ['a.bmp', 'a.ico', 'a.avif'].forEach(n => expect(fileIconClass(n), n).toContain('pi-image'));
        ['a.tsx', 'a.rs', 'a.js', 'a.html', 'a.sql', 'a.scss'].forEach(n => expect(fileIconClass(n), n).toContain('pi-code'));
        // A TIFF renders nowhere here, so it is not shown as a picture.
        expect(fileIconClass('scan.tiff')).toContain('sv-icon-binary');
        // CSV and TSV are both text the editor opens, so they look alike.
        expect(fileIconClass('customers.csv')).toBe(fileIconClass('report.tsv'));
        expect(fileIconClass('customers.csv')).toContain('pi-align-left');
    });

    it('never uses a pencil or an Office brand mark', () => {
        ['a.md', 'a.txt', 'a.log', 'a.xlsx', 'a.docx', 'a.csv'].forEach(n => {
            expect(fileIconClass(n), n).not.toMatch(/pi-file-edit|pi-file-word|pi-file-excel/);
        });
    });

    it('reads a whole known name and a dotfile', () => {
        expect(fileIconClass('build/Dockerfile')).toContain('pi-code');
        expect(fileIconClass('.gitignore')).toContain('pi-align-left');
    });

    it('is case-insensitive', () => {
        expect(fileIconClass('clip.MP4')).toContain('pi-video');
    });

    it('gives the plain file to a name the table does not know', () => {
        expect(fileIconClass('data.xyz')).toBe('pi pi-file text-color-secondary');
        expect(fileIconClass('strange/no-ext-file/here')).toBe('pi pi-file text-color-secondary');
        expect(fileIconClass('')).toBe('pi pi-file text-color-secondary');
    });

    it('gives a lone .gz the icon of the file it holds, and every archive the box', () => {
        expect(fileIconClass('logs/app.log.gz')).toBe(fileIconClass('logs/app.log'));
        expect(fileIconClass('exports/data.json.gz')).toContain('pi-code');
        // An inner name that says nothing keeps the archive's icon.
        expect(fileIconClass('dump.xyz.gz')).toContain('pi-box');
        expect(fileIconClass('blob.gz')).toContain('pi-box');
        expect(fileIconClass('exports/data.json.zst')).toContain('pi-code');
        expect(fileIconClass('blob.zst')).toContain('pi-box');
        // Whatever opens as a folder, by every name archiveKindOf knows.
        for (const name of ['a.zip', 'backup.tar.gz', 'lib.jar', 'backup.tgz', 'backup.tar.zst', 'pkg.whl', 'app.apk', 'Lib.JAR']) {
            expect(fileIconClass(name), name).toContain('pi-box');
        }
    });
});
