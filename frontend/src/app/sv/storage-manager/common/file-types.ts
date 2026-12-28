import mime from 'mime';
import { archiveKindOf } from './archive/archive-path';
import { getFileExtension } from './key-path';

/**
 * What a file is, by its name: the one table the viewer routing, the text editor's language and
 * the list icon (`file-icon.ts`) all read. Lookups are case-insensitive and go through `Map`s, so
 * a name like `constructor` or `__proto__` is just an unknown name rather than an inherited
 * property.
 *
 * A name that is in neither map is UNKNOWN, not text: `fileTypeOf` answers undefined and the
 * caller decides, which for a viewer means reading the first bytes (`content-sniff.ts`).
 */
export type FileKind =
    'image' | 'video' | 'audio' | 'pdf' | 'text' | 'code'
    | 'spreadsheet' | 'document' | 'presentation' | 'archive' | 'font' | 'binary';

export interface FileType {
    kind: FileKind;
    /** The Monaco language id. Set only where the file is text a reader would open. */
    language?: string;
    /** The name says text, but as often names something else, so the first bytes decide. */
    ambiguous?: true;
}

/** Kinds that open on the no-preview card, except the formats `officeFormatOf` names. */
const NO_PREVIEW: ReadonlySet<FileKind> = new Set<FileKind>(
    ['spreadsheet', 'document', 'presentation', 'archive', 'font', 'binary']);

export function hasPreview(kind: FileKind): boolean {
    return !NO_PREVIEW.has(kind);
}

/** What the Office viewer draws a file as: a Word document or a workbook. */
export type OfficeFormat = 'word' | 'spreadsheet';

/** Word's `.doc`, OpenDocument text and presentations are not among them. */
const OFFICE_FORMATS = new Map<string, OfficeFormat>([
    ...['docx', 'docm', 'dotx'].map(ext => [ext, 'word'] as const),
    ...['xlsx', 'xlsm', 'xlsb', 'xltx', 'xls', 'ods'].map(ext => [ext, 'spreadsheet'] as const),
]);

export function officeFormatOf(extension?: string, name?: string): OfficeFormat | undefined {
    const ext = (extension || getFileExtension(baseName(name ?? ''))).toLowerCase();
    return ext ? OFFICE_FORMATS.get(ext) : undefined;
}

export function isTextKind(kind: FileKind): boolean {
    return kind === 'text' || kind === 'code';
}

const KINDS: Record<Exclude<FileKind, 'text' | 'code'>, string[]> = {
    // `tif`/`tiff` render in neither Chrome nor Electron, and `img` is nearly always a disk image,
    // so they are binary until a decoder exists.
    image: ['jpg', 'jpeg', 'jfif', 'pjpeg', 'pjp', 'svg', 'png', 'apng', 'gif', 'avif', 'webp', 'bmp', 'ico', 'cur'],
    // `ogg` is audio: an Ogg file is far more often Vorbis than Theora, and the audio player plays
    // either's sound. `avi` and `wmv` no browser opens: avbridge plays them (`isLegacyVideo`).
    video: ['mp4', 'm4v', 'webm', 'ogv', 'mov', 'mkv', '3gp', 'avi', 'wmv'],
    audio: ['mp3', 'aac', 'wav', 'm4a', 'ogg', 'oga', 'opus', 'weba', 'flac'],
    pdf: ['pdf'],
    spreadsheet: ['xlsx', 'xlsm', 'xlsb', 'xltx', 'xls', 'ods', 'numbers'],
    // OOXML, OpenDocument and EPUB are zips, deliberately not browsed as folders (`archive-path.ts`).
    document: ['docx', 'docm', 'dotx', 'doc', 'odt', 'rtf', 'pages', 'epub'],
    presentation: ['pptx', 'ppt', 'odp'],
    // Besides these, whatever `archiveKindOf` browses. Reaching a viewer means the connector did
    // not open it as a folder: another connector, or an archive in an archive.
    archive: ['bz2', 'xz', '7z', 'rar'],
    font: ['ttf', 'otf', 'woff', 'woff2', 'eot'],
    // `dat`, `db` and `raw` are left out: as often text as not, so their first bytes decide.
    binary: ['tif', 'tiff', 'heic', 'heif', 'psd', 'fig', 'img',
        'bin', 'exe', 'dll', 'so', 'dylib', 'o', 'class', 'wasm', 'pyc', 'msi', 'dmg', 'iso', 'deb', 'rpm',
        'sqlite', 'sqlite3', 'parquet', 'avro', 'orc', 'arrow', 'feather', 'npy', 'pkl'],
};

/** Text by extension, with the Monaco language each opens in. */
const TEXT: Record<string, string> = {
    txt: 'plaintext', text: 'plaintext', log: 'plaintext', csv: 'plaintext', tsv: 'plaintext',
    jsonl: 'plaintext', ndjson: 'plaintext', conf: 'plaintext', diff: 'plaintext', patch: 'plaintext',
    // WebVTT captions: Zoom's transcripts and closed captions.
    vtt: 'plaintext',
    md: 'markdown', markdown: 'markdown',
    cfg: 'ini', ini: 'ini', env: 'ini', properties: 'ini',
    // Dotfiles: `getFileExtension` reads `.gitignore` as the extension `gitignore`.
    gitignore: 'plaintext', gitattributes: 'plaintext', dockerignore: 'plaintext',
    editorconfig: 'ini', npmrc: 'ini',
};

const CODE: Record<string, string> = {
    js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript',
    tsx: 'typescript', html: 'html', htm: 'html', ejs: 'html',
    css: 'css', scss: 'scss', less: 'less', json: 'json', xml: 'xml', yaml: 'yaml', yml: 'yaml',
    toml: 'ini', py: 'python', java: 'java', kt: 'kotlin', cs: 'csharp', c: 'c', h: 'c',
    cpp: 'cpp', hpp: 'cpp', rb: 'ruby', php: 'php', go: 'go', rs: 'rust', swift: 'swift',
    sh: 'shell', bash: 'shell', zsh: 'shell', ps1: 'powershell', bat: 'bat', cmd: 'bat',
    sql: 'sql', dockerfile: 'dockerfile', pug: 'pug', handlebars: 'handlebars', hbs: 'handlebars',
    graphql: 'graphql', tf: 'hcl', lua: 'lua', r: 'r', scala: 'scala', dart: 'dart',
    xsd: 'xml', xsl: 'xml', xslt: 'xml', wsdl: 'xml', rss: 'xml', atom: 'xml',
    xaml: 'xml', kml: 'xml', gpx: 'xml',
};

/** Files known by their whole name, which often have no extension at all. */
const BY_NAME: Array<[FileKind, string, string[]]> = [
    ['code', 'dockerfile', ['dockerfile', 'containerfile']],
    ['code', 'ruby', ['vagrantfile', 'gemfile', 'rakefile']],
    ['code', 'shell', ['.bashrc', '.zshrc', '.profile']],
    ['code', 'plaintext', ['makefile', 'gnumakefile', 'jenkinsfile']],
    ['text', 'plaintext', ['procfile', 'license', 'readme', 'changelog']],
];

const BY_EXTENSION = new Map<string, FileType>([
    ...Object.entries(KINDS).flatMap(([kind, extensions]) =>
        extensions.map(ext => [ext, { kind: kind as FileKind }] as const)),
    ...Object.entries(TEXT).map(([ext, language]) => [ext, { kind: 'text' as FileKind, language }] as const),
    ...Object.entries(CODE).map(([ext, language]) => [ext, { kind: 'code' as FileKind, language }] as const),
]);
// SVG is an image that is also XML text.
BY_EXTENSION.set('svg', { kind: 'image', language: 'xml' });
// TypeScript, or an MPEG transport stream: an HLS video segment is `seg-001.ts`.
BY_EXTENSION.set('ts', { kind: 'code', language: 'typescript', ambiguous: true });

const NAMED = new Map<string, FileType>(BY_NAME.flatMap(([kind, language, names]) =>
    names.map(name => [name, { kind, language }] as const)));

/** The last segment of a path, a folder's trailing slash dropped. */
export function baseName(name: string): string {
    const path = (name ?? '').replace(/\/$/, '');
    return path.slice(path.lastIndexOf('/') + 1);
}

/**
 * The type a file declares, or undefined when the table does not know it. The whole `name` wins
 * when the table knows it (`Dockerfile`, `.gitignore`); otherwise `extension`, or the one the name
 * carries. Either may be absent.
 *
 * An explicit `extension` outranks what the name says of archives: a `.gz` shown decompressed
 * arrives as the archive's name with the inner file's extension (`app.log.gz`, `log`), and it is
 * the log that is shown.
 */
export function fileTypeOf(extension?: string, name?: string): FileType | undefined {
    const base = baseName(name ?? '').toLowerCase();
    const ext = (extension || getFileExtension(base)).toLowerCase();
    return (base ? NAMED.get(base) : undefined)
        ?? (ext ? BY_EXTENSION.get(ext) : undefined)
        ?? (archiveKindOf(extension ? `x.${ext}` : base) ? { kind: 'archive' } : undefined);
}

/**
 * What a browser tab may show inline, by extension: only formats browsers render, never a
 * scriptable one. An explicit list rather than the `mime` package, whose `image/*`, `video/*` and
 * `audio/*` reach `.psd`, `.tif` and `index.ts` (an MPEG stream), and whose table differs from the
 * backend's. Kept the same as `TAB_SAFE_TYPES` in the server's `S3Service`; widening it is a security
 * decision, see backend/docs/design-notes/secrets-and-storage.md.
 */
const TAB_SAFE_TYPES = new Map<string, string>([
    ...['jpg', 'jpeg', 'jpe', 'jfif', 'pjpeg', 'pjp'].map(ext => [ext, 'image/jpeg'] as const),
    ['png', 'image/png'], ['apng', 'image/apng'], ['gif', 'image/gif'], ['webp', 'image/webp'],
    ['avif', 'image/avif'], ['bmp', 'image/bmp'], ['ico', 'image/x-icon'],
    ['mp4', 'video/mp4'], ['m4v', 'video/mp4'], ['webm', 'video/webm'], ['ogv', 'video/ogg'],
    ['mp3', 'audio/mpeg'], ['m4a', 'audio/mp4'], ['aac', 'audio/aac'], ['wav', 'audio/wav'],
    ['ogg', 'audio/ogg'], ['oga', 'audio/ogg'], ['opus', 'audio/ogg'], ['weba', 'audio/webm'],
    ['flac', 'audio/flac'],
    ['pdf', 'application/pdf'],
    // Without the charset a browser falls back to its locale's encoding and garbles UTF-8.
    ...['txt', 'text', 'log', 'md', 'csv', 'tsv'].map(ext => [ext, 'text/plain; charset=utf-8'] as const),
]);

/**
 * The type a browser tab may show a file as, by its name, or undefined: HTML, SVG and unknown names
 * among them, which opened inline would run their scripts on the bucket's origin, and formats a tab
 * cannot render, which would open as a broken player.
 */
export function tabSafeType(name: string): string | undefined {
    const base = baseName(name);
    const dot = base.lastIndexOf('.');
    return dot < 1 ? undefined : TAB_SAFE_TYPES.get(base.slice(dot + 1).toLowerCase());
}

/**
 * What to call the copy of a file that the system's default program opens, or undefined for a file it
 * may not be handed: the type decides which program starts, so a script or an installer would run.
 * What a tab may show, less the tables: a spreadsheet program reads formulas in them. Taken from
 * the id or, where that names no file, the name. Kept the same as `DEFAULT_APP_EXTENSIONS` in
 * `electron/main/ipc/default-app.ts`, which is what enforces it.
 */
export function defaultAppName(id: string, name: string | undefined): string | undefined {
    return [id, name].map(baseName).find(file => tabSafeType(file) && !/\.[ct]sv$/i.test(file));
}

/** Image formats that can carry an alpha channel, so a viewer shows what is behind a clear pixel. */
const ALPHA = new Set(['png', 'apng', 'webp', 'gif', 'svg', 'avif', 'ico', 'cur']);

export function mayBeTransparent(extension?: string): boolean {
    return ALPHA.has((extension ?? '').toLowerCase());
}

/** The registered MIME type, for the no-preview state; `mime` is the table, not this file. */
export function mimeOf(extension?: string, name?: string): string {
    const base = baseName(name ?? '');
    return mime.getType(extension ? `x.${extension}` : base) ?? 'application/octet-stream';
}

/** The Monaco language for a file, 'plaintext' when the table names none. */
export function languageOf(extension?: string, name?: string): string {
    return fileTypeOf(extension, name)?.language ?? 'plaintext';
}

const KIND_LABEL: Record<FileKind, string> = {
    image: 'Image', video: 'Video', audio: 'Audio', pdf: 'PDF document', text: 'Text', code: 'Source code',
    spreadsheet: 'Spreadsheet', document: 'Document', presentation: 'Presentation', archive: 'Archive', font: 'Font', binary: 'Binary file',
};

export function kindLabel(kind: FileKind): string {
    return KIND_LABEL[kind];
}
