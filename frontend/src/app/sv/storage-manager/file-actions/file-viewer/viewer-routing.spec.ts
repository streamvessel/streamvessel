import { holdsPicture, isLegacyVideo, opensInTextEditor, viewerFor, ViewerKind } from './viewer-routing';

describe('viewerFor', () => {

    // Re-listed rather than imported on purpose: this is the copy that catches a copy.
    // Deleting an entry from file-types.ts must fail here.
    const EVERY_MEDIA_EXTENSION: Array<[
        string,
        ViewerKind
    ]> = [
        ['jpg', 'image'], ['jpeg', 'image'], ['jfif', 'image'], ['pjpeg', 'image'],
        ['pjp', 'image'], ['svg', 'image'], ['png', 'image'], ['gif', 'image'], ['apng', 'image'],
        ['avif', 'image'], ['webp', 'image'], ['bmp', 'image'], ['ico', 'image'], ['cur', 'image'],
        ['mp4', 'video'], ['m4v', 'video'], ['webm', 'video'], ['ogv', 'video'], ['mov', 'video'],
        ['mkv', 'video'], ['3gp', 'video'], ['avi', 'video'], ['wmv', 'video'],
        ['mp3', 'audio'], ['aac', 'audio'], ['wav', 'audio'], ['m4a', 'audio'],
        ['flac', 'audio'], ['opus', 'audio'], ['oga', 'audio'], ['weba', 'audio'], ['ogg', 'audio'],
        ['pdf', 'pdf'],
    ];

    EVERY_MEDIA_EXTENSION.forEach(([extension, kind]) => {
        it(`routes ${extension} to the ${kind} viewer`, () => {
            expect(viewerFor(extension)).toBe(kind);
        });
    });

    // An Ogg file is far more often Vorbis than Theora, and the audio player plays either's sound.
    it('routes ogg to audio, not video', () => {
        expect(viewerFor('ogg')).toBe('audio');
    });

    // Every kind the issue names, each of which used to open in an editable Monaco.
    const NO_PREVIEW: Array<[
        string,
        string
    ]> = [
        ['numbers', 'spreadsheet'],
        ['doc', 'document'], ['odt', 'document'], ['rtf', 'document'], ['epub', 'document'],
        ['pptx', 'presentation'], ['ppt', 'presentation'], ['odp', 'presentation'],
        ['zip', 'archive'], ['tar', 'archive'], ['7z', 'archive'], ['gz', 'archive'],
        ['ttf', 'font'], ['otf', 'font'], ['woff', 'font'], ['woff2', 'font'],
        ['bin', 'binary'], ['exe', 'binary'], ['fig', 'binary'], ['psd', 'binary'], ['heic', 'binary'],
        ['sqlite', 'binary'], ['parquet', 'binary'],
        // Chrome and Electron render none of these, and `img` is nearly always a disk image.
        ['img', 'binary'], ['tif', 'binary'], ['tiff', 'binary'],
    ];

    NO_PREVIEW.forEach(([extension, kind]) => {
        it(`gives ${extension} (${kind}) the no-preview card, never the editor`, () => {
            expect(viewerFor(extension)).toBe('none');
            expect(opensInTextEditor(extension)).toBe(false);
        });
    });

    it('opens Word documents and workbooks in the Office viewer, never the editor', () => {
        ['docx', 'docm', 'dotx', 'xlsx', 'xlsm', 'xlsb', 'xltx', 'xls', 'ods'].forEach(extension => {
            expect(viewerFor(extension), extension).toBe('office');
            expect(opensInTextEditor(extension), extension).toBe(false);
        });
        expect(viewerFor('', 'reports/q3.docx')).toBe('office');
    });

    it('opens known text and code in the editor', () => {
        ['txt', 'md', 'csv', 'log', 'json', 'yaml', 'yml', 'tsx', 'py', 'sh'].forEach(extension => expect(viewerFor(extension), extension).toBe('text'));
    });

    // ExplorerItem.extension preserves case. Losing that makes IMG_001.PNG route to the editor
    // and REPORT.XLSX back into an editable Monaco.
    it('matches case-insensitively', () => {
        expect(viewerFor('PNG')).toBe('image');
        expect(viewerFor('Mp4')).toBe('video');
        expect(viewerFor('FLAC')).toBe('audio');
        expect(viewerFor('XLSX')).toBe('office');
        expect(viewerFor('', 'BUDGET.XLSX')).toBe('office');
        expect(viewerFor('PPTX')).toBe('none');
    });

    it('knows files by their whole name, which often have no extension', () => {
        ['Dockerfile', 'Makefile', '.gitignore', 'docker/Dockerfile', 'DOCKERFILE'].forEach(name => expect(viewerFor('', name), name).toBe('text'));
    });

    // Not text: FileViewService reads the head of an unknown file before it picks the editor.
    it('calls a name the table does not know unknown, so it is sniffed first', () => {
        expect(viewerFor('')).toBe('unknown');
        expect(viewerFor('', 'notes')).toBe('unknown');
        expect(viewerFor('xyz123')).toBe('unknown');
    });

    // An HLS video segment is `seg-001.ts`; `dat`, `db` and `raw` are as often text as not.
    it('reads the first bytes of a name that says text but often is not', () => {
        ['ts', 'TS', 'dat', 'db', 'raw'].forEach(extension => expect(viewerFor(extension), extension).toBe('unknown'));
        expect(opensInTextEditor('ts')).toBe(true);
    });

    // A .gz shown decompressed arrives as the archive's name with the inner file's extension.
    it('routes a decompressed .gz by the file inside, not as an archive', () => {
        expect(viewerFor('log', 'app.log.gz')).toBe('text');
        // The Office viewer reads the stored bytes, which here are gzip's.
        expect(viewerFor('xlsx', 'report.xlsx.gz')).toBe('none');
        expect(viewerFor('foo', 'x.foo.gz')).toBe('unknown');
    });

    it('treats every archive the S3 connector browses as an archive', () => {
        ['zip', 'jar', 'apk', 'whl', 'tgz'].forEach(extension => expect(viewerFor(extension), extension).toBe('none'));
        expect(viewerFor('gz', 'logs.tar.gz')).toBe('none');
    });

    // A Map, not an object: an inherited property is not a file type.
    it('does not read inherited properties as types', () => {
        expect(viewerFor('constructor')).toBe('unknown');
        expect(viewerFor('__proto__')).toBe('unknown');
        expect(viewerFor('', 'toString')).toBe('unknown');
    });

    it('treats a nullish extension as unknown rather than throwing', () => {
        expect(viewerFor(undefined)).toBe('unknown');
        expect(viewerFor(null)).toBe('unknown');
    });
});

describe('opensInTextEditor', () => {

    it('is true for text, code and an unknown extension', () => {
        expect(opensInTextEditor('txt')).toBe(true);
        expect(opensInTextEditor('json')).toBe(true);
        expect(opensInTextEditor('xyz123')).toBe(true);
        expect(opensInTextEditor('', 'Makefile')).toBe(true);
    });

    it('is false for each media family and for every kind without a preview', () => {
        ['png', 'mp4', 'mp3', 'pdf', 'zip', 'xlsx', 'ttf', 'exe'].forEach(extension => expect(opensInTextEditor(extension), extension).toBe(false));
    });

    describe('holdsPicture', () => {
        it('names the containers that hold a picture as a rule, and not those that often hold sound alone', () => {
            expect(['mp4', 'MOV', 'm4v', 'ogv'].map(holdsPicture)).toEqual([true, true, true, true]);
            expect(['webm', 'ogg', 'mp3', ''].map(holdsPicture)).toEqual([false, false, false, false]);
        });
    });

    describe('isLegacyVideo', () => {
        it('names the containers avbridge plays instead of <video>, in any case', () => {
            expect(['avi', 'WMV'].map(isLegacyVideo)).toEqual([true, true]);
            expect(['mp4', 'mkv', 'webm', '', undefined].map(isLegacyVideo)).toEqual([false, false, false, false, false]);
        });
    });
});
