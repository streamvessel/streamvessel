import type { languages } from 'monaco-editor';
import { canFormat, editorLanguage, LONG_LINE, PLAIN_TEXT, wrapsByDefault } from './editor-language';

describe('editor-language', () => {
    // A slice of what `monaco.languages.getLanguages()` answers.
    const registered: languages.ILanguageExtensionPoint[] = [
        { id: 'protobuf', extensions: ['.proto'] },
        { id: 'perl', extensions: ['.pl', '.PM'] },
        { id: 'restructuredtext', extensions: ['.rst'] },
        { id: 'pascaligo', filenames: ['Ligofile'], extensions: ['.ligo'] },
    ];

    describe('editorLanguage', () => {
        it('ignores case, in the extension and in the name', () => {
            expect(editorLanguage('JSON', 'UPPERCASE-CONFIG.JSON')).toBe('json');
            expect(editorLanguage('MD', 'README.MD')).toBe('markdown');
            expect(editorLanguage('', 'Config.YML')).toBe('yaml');
        });

        it('knows files by their name', () => {
            expect(editorLanguage('', 'Dockerfile')).toBe('dockerfile');
            expect(editorLanguage('gitignore', '.gitignore')).toBe(PLAIN_TEXT);
            expect(editorLanguage('', 'Gemfile')).toBe('ruby');
        });

        it('covers the common types the old map missed', () => {
            for (const [ext, language] of [['yml', 'yaml'], ['tsx', 'typescript'], ['jsx', 'javascript'],
                ['rs', 'rust'], ['kt', 'kotlin'], ['c', 'c'], ['h', 'c'], ['env', 'ini']]) {
                expect(editorLanguage(ext, `x.${ext}`), ext).toBe(language);
            }
        });

        it('answers only real Monaco ids for the old map\'s invented ones', () => {
            for (const ext of ['properties', 'diff', 'toml', 'conf', 'log', 'svg', 'ejs']) {
                expect(['ini', 'plaintext', 'xml', 'html'], ext).toContain(editorLanguage(ext, `x.${ext}`));
            }
        });

        it('reads no inherited property as a language', () => {
            for (const ext of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
                expect(editorLanguage(ext, `x.${ext}`, registered), ext).toBe(PLAIN_TEXT);
            }
            expect(editorLanguage('', 'constructor', registered)).toBe(PLAIN_TEXT);
        });

        it('fills the table\'s gaps from Monaco\'s registry, by name and by extension', () => {
            expect(editorLanguage('proto', 'api.proto', registered)).toBe('protobuf');
            expect(editorLanguage('pm', 'Module.pm', registered)).toBe('perl');
            expect(editorLanguage('', 'LIGOFILE', registered)).toBe('pascaligo');
        });

        it('falls back to plain text', () => {
            expect(editorLanguage('xyz', 'a.xyz', registered)).toBe(PLAIN_TEXT);
            expect(editorLanguage('', 'noext', registered)).toBe(PLAIN_TEXT);
            expect(editorLanguage(undefined, undefined)).toBe(PLAIN_TEXT);
        });
    });

    it('offers Format only where Monaco has a formatter', () => {
        for (const language of ['json', 'css', 'scss', 'less', 'html', 'javascript', 'typescript', 'xml']) {
            expect(canFormat(language), language).toBe(true);
        }
        for (const language of ['plaintext', 'yaml', 'markdown', 'python', 'sql']) {
            expect(canFormat(language), language).toBe(false);
        }
    });

    describe('wrapsByDefault', () => {
        it('wraps prose and tables', () => {
            for (const ext of ['md', 'TXT', 'csv']) {
                expect(wrapsByDefault(ext, `a.${ext}`, 'short'), ext).toBe(true);
            }
        });

        it('leaves code unwrapped while its lines are short', () => {
            expect(wrapsByDefault('json', 'a.json', '{\n  "a": 1\n}')).toBe(false);
        });

        it('wraps a file with a line over the limit, wherever the line is', () => {
            const long = 'x'.repeat(LONG_LINE + 1);
            expect(wrapsByDefault('json', 'events.min.json', long)).toBe(true);
            expect(wrapsByDefault('js', 'a.js', `short\n${long}\nshort`)).toBe(true);
            expect(wrapsByDefault('js', 'a.js', 'x'.repeat(LONG_LINE))).toBe(false);
        });
    });
});
