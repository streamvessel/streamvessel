import type { languages } from 'monaco-editor';
import { baseName, fileTypeOf } from '../../common/file-types';
import { getFileExtension } from '../../common/key-path';
import { TableFormat } from './csv-table/delimited-text';

export const PLAIN_TEXT = 'plaintext';

/** The languages Monaco has a document formatter for (XML's is ours); Format is offered for these only. */
const FORMATTABLE: ReadonlySet<string> = new Set(['json', 'css', 'scss', 'less', 'html', 'javascript', 'typescript', 'xml']);

/** Prose and tables, which read better wrapped whatever their line lengths. */
const WRAPPED: ReadonlySet<string> = new Set(['md', 'markdown', 'txt', 'text', 'csv', 'tsv']);

/** A line longer than this (minified JSON, a one-line bundle) is unreadable unwrapped. */
export const LONG_LINE = 500;

/** The name and extension the lookups compare, both lower-cased. */
function nameParts(extension: string | undefined, name: string | undefined): { base: string; ext: string } {
    const base = baseName(name ?? '').toLowerCase();
    return { base, ext: (extension || getFileExtension(base)).toLowerCase() };
}

/**
 * The Monaco language for a file: the shared type table first, then Monaco's own registry
 * (`getLanguages()`, by `filenames[]` and then `extensions[]`) for a name the table has no
 * language for, then plain text. Both lookups ignore case and read arrays, never an object's
 * keys, so `x.constructor` is just an unknown extension.
 */
export function editorLanguage(extension: string | undefined, name: string | undefined,
                               registered: readonly languages.ILanguageExtensionPoint[] = []): string {
    const known = fileTypeOf(extension, name)?.language;
    if (known) {
        return known;
    }
    const { base, ext } = nameParts(extension, name);
    const byName = base ? registered.find(lang => lang.filenames?.some(f => f.toLowerCase() === base)) : undefined;
    const byExtension = ext ? registered.find(lang => lang.extensions?.some(e => e.toLowerCase() === `.${ext}`)) : undefined;
    return (byName ?? byExtension)?.id ?? PLAIN_TEXT;
}

/** CSV and TSV, which the editor also shows as a table. */
export function tableFormatOf(extension: string | undefined, name: string | undefined): TableFormat | undefined {
    const { ext } = nameParts(extension, name);
    return ext === 'csv' || ext === 'tsv' ? ext : undefined;
}

export function canFormat(language: string): boolean {
    return FORMATTABLE.has(language);
}

/** Whether a file opens wrapped when the user has not said otherwise for its language. */
export function wrapsByDefault(extension: string | undefined, name: string | undefined, content: string): boolean {
    return WRAPPED.has(nameParts(extension, name).ext) || hasLineLongerThan(content ?? '', LONG_LINE);
}

function hasLineLongerThan(text: string, limit: number): boolean {
    let start = 0;
    while (start < text.length) {
        const end = text.indexOf('\n', start);
        const stop = end < 0 ? text.length : end;
        if (stop - start > limit) {
            return true;
        }
        start = stop + 1;
    }
    return false;
}
