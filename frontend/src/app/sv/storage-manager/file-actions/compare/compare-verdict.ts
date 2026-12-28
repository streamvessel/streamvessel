import { SideContent } from './compare-reader';

/**
 * What a comparison shows once both sides are read.
 *
 * - `diff`: both are text, shown in the diff editor. `bytesNote` says why bytes that differ show
 *   no difference: the same text in another encoding (a BOM, UTF-16 against UTF-8, Windows-1252),
 *   or the same lines with other line endings, which Monaco does not compare. "Text identical, …
 *   differ", never "No differences".
 * - `card`: the bytes cannot be diffed, and the card says one of three things. "Identical" only when
 *   both were read whole and compared. Checksums are never compared: an S3 ETag, a GitHub blob SHA
 *   and a Drive checksum mean different things, and an equal ETag proves nothing across providers.
 * - `blocked`: on web the browser refused a side's read; that side shows the CORS remedy.
 */
export type CompareView =
    | { kind: 'diff'; left: string; right: string; bytesNote: BytesNote }
    | { kind: 'card'; verdict: CardVerdict }
    | { kind: 'blocked' };

export type CardVerdict = 'identical' | 'differ' | 'unknown';

/** Why two texts' bytes differ where their lines do not, or null where the bytes are the same. */
export type BytesNote = 'encoding' | 'line-endings' | null;

function bytesNote(left: SideContent & { kind: 'text' }, right: SideContent & { kind: 'text' }): BytesNote {
    if (sameBytes(left.bytes, right.bytes)) { return null; }
    if (left.text === right.text) { return 'encoding'; }
    const lines = (text: string) => text.replace(/\r\n?/g, '\n');
    return lines(left.text) === lines(right.text) ? 'line-endings' : null;
}

export const VERDICT_TEXT: Record<CardVerdict, string> = {
    identical: 'Identical',
    differ: 'Contents differ',
    unknown: 'Can\'t tell without downloading both',
};

export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
    if (a.length !== b.length) { return false; }
    for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) { return false; }
    }
    return true;
}

/** A side whose read came out larger than its listed size (an LFS pointer's): that size says nothing. */
function listedSizeWrong(side: SideContent): boolean {
    return side.kind === 'too-large' && !!side.listedSizeWrong;
}

function wholeBytes(side: SideContent): Uint8Array | undefined {
    return side.kind === 'text' || side.kind === 'bytes' ? side.bytes : undefined;
}

/**
 * The card's verdict. Read whole on both sides, the bytes decide. Otherwise two stored sizes that
 * differ say the contents differ (a size is the object's own, on any connector), and anything else
 * cannot be told without reading both.
 */
export function cardVerdict(left: SideContent, right: SideContent,
                            sizes: { left?: number; right?: number } = {}): CardVerdict {
    const a = wholeBytes(left);
    const b = wholeBytes(right);
    if (a && b) { return sameBytes(a, b) ? 'identical' : 'differ'; }
    const sizeA = a?.length ?? (listedSizeWrong(left) ? undefined : sizes.left);
    const sizeB = b?.length ?? (listedSizeWrong(right) ? undefined : sizes.right);
    if (sizeA !== undefined && sizeB !== undefined && sizeA !== sizeB) { return 'differ'; }
    return 'unknown';
}

/**
 * What the window shows for two sides. `sizes` are the stored sizes from the listing, absent for a
 * side shown through `viewAs`, whose stored size is the archive's.
 */
export function compareView(left: SideContent, right: SideContent,
                            sizes: { left?: number; right?: number } = {}): CompareView {
    if (left.kind === 'blocked' || right.kind === 'blocked') {
        return { kind: 'blocked' };
    }
    if (left.kind === 'text' && right.kind === 'text') {
        return {
            kind: 'diff', left: left.text, right: right.text,
            bytesNote: bytesNote(left, right),
        };
    }
    return { kind: 'card', verdict: cardVerdict(left, right, sizes) };
}

/** Why a side is on the card rather than in the diff, for the line under its name. */
export function sideNote(side: SideContent): string {
    switch (side.kind) {
        case 'text': return 'Text';
        case 'bytes': return 'Not text';
        case 'too-large': return 'Too large to compare here';
        case 'unread':
        case 'failed': return side.reason;
        case 'blocked': return 'The browser couldn\'t read this file';
    }
}
