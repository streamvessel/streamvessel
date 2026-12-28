import { archiveKindOf } from '../../common/archive/archive-path';
import { baseName, fileTypeOf, hasPreview, isTextKind, officeFormatOf } from '../../common/file-types';

/**
 * `none` is the no-preview card: a kind no viewer here can show. `unknown` is a name the type
 * table does not know, which `FileViewService` reads the first bytes of before it picks the editor
 * or the card.
 */
export type ViewerKind = 'image' | 'video' | 'audio' | 'pdf' | 'office' | 'text' | 'none' | 'unknown';

export function viewerFor(extension: string, name?: string): ViewerKind {
    const type = fileTypeOf(extension, name);
    if (!type || type.ambiguous) { return 'unknown'; }
    // A `.gz` shown decompressed reads as its inner file, but the Office viewer reads the stored bytes.
    if (officeFormatOf(extension, name) && !archiveKindOf(baseName(name ?? ''))) { return 'office'; }
    if (!hasPreview(type.kind)) { return 'none'; }
    if (isTextKind(type.kind)) { return 'text'; }
    return type.kind as ViewerKind;
}

/**
 * Containers that hold a picture as a rule, so one that loads without any is a video whose
 * picture this browser cannot decode. WebM carries sound alone just as often (and Ogg is audio).
 */
export function holdsPicture(extension: string): boolean {
    return fileTypeOf(extension)?.kind === 'video' && (extension ?? '').toLowerCase() !== 'webm';
}

/** Containers no browser's `<video>` opens (AVI, and ASF as WMV), which avbridge plays instead. */
const LEGACY_VIDEO: ReadonlySet<string> = new Set(['avi', 'wmv']);

export function isLegacyVideo(extension: string | undefined): boolean {
    return LEGACY_VIDEO.has((extension ?? '').toLowerCase());
}

/** ObjectViewEvent.edit reaches Monaco and nothing else, so this is where Edit is offered. An
 *  unknown file may be text; one that is not opens on the card instead, whatever Edit asked. */
export function opensInTextEditor(extension: string, name?: string): boolean {
    const viewer = viewerFor(extension, name);
    return viewer === 'text' || viewer === 'unknown';
}
