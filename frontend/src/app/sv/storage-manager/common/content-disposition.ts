export function isContentDisposition(key: string): boolean {
    return typeof key === 'string' && key.trim().toLowerCase() === 'content-disposition';
}

/**
 * The value with its RFC 6266 `filename*` folded into a plain quoted `filename`, or the value
 * untouched when there is nothing to fold or the encoded name cannot be trusted.
 */
export function decodeContentDisposition(value: any): any {
    if (typeof value !== 'string') {
        return value;
    }
    const parts = splitParameters(value);
    const encodedAt = indexOfParameter(parts, 'filename*', 0);
    if (encodedAt < 0 || hasDuplicate(parts, 'filename*') || hasDuplicate(parts, 'filename')
        || hasContinuation(parts)) {
        return value;
    }
    const plainAt = indexOfParameter(parts, 'filename', 0);
    const name = decodeExtValue(parameterValue(parts[encodedAt]));
    if (!name.trim() || hasUnsafeCharacter(name)) {
        return value;
    }
    const at = plainAt < 0 ? encodedAt : plainAt;
    parts[at] = `${leadingSpace(parts[at])}filename="${escapeQuoted(name)}"`;
    if (plainAt >= 0) {
        parts.splice(encodedAt, 1);
    }
    return parts.join(';');
}

/** Splits on `;` outside quoted strings, where `\` escapes the character after it. */
function splitParameters(value: string): string[] {
    const parts: string[] = [];
    let start = 0;
    let quoted = false;
    for (let i = 0; i < value.length; i++) {
        const c = value[i];
        if (quoted && c === '\\') {
            i++;
        } else if (c === '"') {
            quoted = !quoted;
        } else if (c === ';' && !quoted) {
            parts.push(value.slice(start, i));
            start = i + 1;
        }
    }
    parts.push(value.slice(start));
    return parts;
}

/** The name must match whole, so `xfilename*` and `filename*0*` are other parameters. */
function indexOfParameter(parts: string[], name: string, from: number): number {
    for (let i = from; i < parts.length; i++) {
        if (parameterName(parts[i]) === name) {
            return i;
        }
    }
    return -1;
}

/** A repeated parameter leaves the value naming two different files. */
function hasDuplicate(parts: string[], name: string): boolean {
    const first = indexOfParameter(parts, name, 0);
    return first >= 0 && indexOfParameter(parts, name, first + 1) >= 0;
}

/** RFC 2231 continuations are never reassembled, so one is a second name we cannot read. */
function hasContinuation(parts: string[]): boolean {
    return parts.some(part => /^filename\*\d+\*?$/.test(parameterName(part)));
}

function parameterName(part: string): string {
    const eq = part.indexOf('=');
    return eq < 0 ? '' : part.slice(0, eq).trim().toLowerCase();
}

function parameterValue(part: string): string {
    return part.slice(part.indexOf('=') + 1).trim();
}

/** `charset'language'percent-encoded`, UTF-8 only. Empty means the name is not usable. */
function decodeExtValue(extValue: string): string {
    const parsed = /^([^']*)'[^']*'(.*)$/.exec(extValue);
    if (!parsed || parsed[1].toLowerCase() !== 'utf-8') {
        return '';
    }
    try {
        return decodeURIComponent(parsed[2]);
    } catch {
        return '';
    }
}

/** Control and format characters, which render as a name other than the one stored. */
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

/** Both are format characters, but ZWJ builds emoji sequences and ZWNJ is required Persian
 *  and Indic orthography, so a name carrying either is still the name it appears to be. */
const MEANINGFUL_FORMAT = new Set([0x200c, 0x200d]);

function hasUnsafeCharacter(name: string): boolean {
    for (const c of name) {
        if (INVISIBLE.test(c) && !MEANINGFUL_FORMAT.has(c.codePointAt(0))) {
            return true;
        }
    }
    return false;
}

function leadingSpace(part: string): string {
    return /^\s*/.exec(part)[0];
}

function escapeQuoted(name: string): string {
    return name.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}
