import { archiveKindOf, isLoneFileKind, loneFileName } from './archive/archive-path';
import { FileKind, fileTypeOf } from './file-types';

/**
 * One icon per kind of `file-types.ts`, so the list shows what View will open: a name the
 * table calls text opens in the editor and looks like text here. Glyphs that would read as
 * an action (a pencil) or a brand (the Office marks) are left out on purpose.
 */
const KIND_CLASS: Record<FileKind, string> = {
    image:       'pi pi-image text-purple-600',
    video:       'pi pi-video text-indigo-600',
    audio:       'pi pi-volume-up text-pink-600',
    pdf:         'pi pi-file-pdf text-red-600',
    code:        'pi pi-code text-cyan-600',
    text:        'pi pi-align-left text-bluegray-600',
    spreadsheet: 'pi pi-table text-green-600',
    document:    'sv-icon sv-icon-file-text text-blue-600',
    presentation: 'pi pi-desktop text-orange-600',
    archive:     'pi pi-box text-orange-600',
    font:        'sv-icon sv-icon-type text-teal-600',
    binary:      'sv-icon sv-icon-binary text-color-secondary',
};

const UNKNOWN_CLASS = 'pi pi-file text-color-secondary';

/**
 * Icon class plus PrimeFlex colour for a file name or full key, by the kind the type table
 * gives it. A name the table does not know gets the plain file. Folders are not here —
 * EntryIconComponent renders them.
 */
export function fileIconClass(key: string): string {
    const name = key ? key.slice(key.lastIndexOf('/') + 1) : '';
    // A lone .gz or .zst opens as the file it holds, so it looks like that file: `app.log.gz` is a log.
    // One whose inner name says nothing keeps the archive's icon.
    const inner = isLoneFileKind(archiveKindOf(name)) ? fileTypeOf(undefined, loneFileName(name))?.kind : undefined;
    if (inner) {
        return KIND_CLASS[inner];
    }
    const kind = key ? fileTypeOf(undefined, key)?.kind : undefined;
    return kind ? KIND_CLASS[kind] : UNKNOWN_CLASS;
}
