import { fileTypeOf, languageOf, mimeOf, tabSafeType } from './file-types';

describe('file-types', () => {

    it('names the registered MIME type, octet-stream where there is none', () => {
        expect(mimeOf('xlsx')).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        expect(mimeOf('', 'dir/Report.DOCX'))
            .toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document');
        expect(mimeOf('parquet')).toBe('application/octet-stream');
        expect(mimeOf('', 'tool')).toBe('application/octet-stream');
    });

    it('prefers the whole name, then the extension given, then the name\'s own', () => {
        expect(fileTypeOf('', 'Dockerfile')?.language).toBe('dockerfile');
        expect(fileTypeOf('json', 'x')?.language).toBe('json');
        expect(fileTypeOf(undefined, 'dir/x.YML')?.language).toBe('yaml');
        expect(fileTypeOf(undefined, '.gitignore')?.kind).toBe('text');
        expect(fileTypeOf(undefined, 'Transcript.VTT')?.kind).toBe('text');
    });

    it('takes a decompressed .gz by the file inside', () => {
        expect(languageOf('json', 'data.json.gz')).toBe('json');
        expect(mimeOf('xlsx', 'report.xlsx.gz'))
            .toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        expect(fileTypeOf('gz', 'logs.tar.gz')?.kind).toBe('archive');
    });

    it('gives the Monaco language case-insensitively, plaintext when it names none', () => {
        expect(languageOf(undefined, 'APP.TS')).toBe('typescript');
        expect(languageOf('Py')).toBe('python');
        expect(languageOf(undefined, 'notes')).toBe('plaintext');
        expect(languageOf('')).toBe('plaintext');
    });

    describe('tabSafeType', () => {
        // The mime package calls these image, video or audio; a tab would show a broken player.
        it('types nothing a tab cannot render', () => {
            for (const name of ['src/index.ts', 'design.psd', 'scan.tif', 'list.m3u', 'clip.mkv']) {
                expect(tabSafeType(name), name).toBeUndefined();
            }
        });

        it('types the passive kinds a tab may show', () => {
            expect(tabSafeType('pics/photo.JPG')).toBe('image/jpeg');
            expect(tabSafeType('scan.jpe')).toBe('image/jpeg');
            expect(tabSafeType('a.webp')).toBe('image/webp');
            expect(tabSafeType('clip.mp4')).toBe('video/mp4');
            expect(tabSafeType('song.mp3')).toBe('audio/mpeg');
            expect(tabSafeType('doc.pdf')).toBe('application/pdf');
            expect(tabSafeType('notes.txt')).toBe('text/plain; charset=utf-8');
            expect(tabSafeType('app.log')).toBe('text/plain; charset=utf-8');
        });

        // Inline, these would run their scripts on the bucket's origin.
        it('types nothing that can run, nor a name it does not know', () => {
            for (const name of ['page.html', 'icon.svg', 'feed.xml', 'app.js', 'blob', 'a.unknownext', '.png']) {
                expect(tabSafeType(name), name).toBeUndefined();
            }
        });
    });
});
