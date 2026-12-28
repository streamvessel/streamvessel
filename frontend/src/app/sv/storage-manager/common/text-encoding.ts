/**
 * Decoding a stored text file so that saving it again writes back the same bytes.
 *
 * A byte order mark names the encoding. Without one, strict UTF-8 is tried, and anything that
 * is not UTF-8 is read as Windows-1252, which maps every byte to its own character (the WHATWG
 * decoder sends the five bytes it leaves undefined to the matching C1 control), so encoding
 * the text again restores each byte that was not edited. The guess can be wrong — a Cyrillic
 * or Shift-JIS file shows the wrong letters — but even then a save changes only what was typed.
 */

export type TextEncodingName = 'utf-8' | 'utf-16le' | 'utf-16be' | 'windows-1252';

export interface DecodedText {
    text: string;
    encoding: TextEncodingName;
    /** The file began with a byte order mark, which a save writes again. */
    bom: boolean;
    /** Encoding `text` again gives back the stored bytes. False only for a file whose BOM
     *  names UTF-16 and whose body is not valid UTF-16, shown with replacement characters. */
    lossless: boolean;
}

import { concatBytes } from './archive/byte-reader';

/** A character typed into a file whose encoding has no byte for it. */
export class UnencodableText extends Error {
    constructor(readonly character: string, readonly encoding: TextEncodingName) {
        super(`“${character}” can't be saved in ${encodingLabel(encoding, false)}`);
        this.name = 'UnencodableText';
    }
}

const UTF8_BOM = [0xEF, 0xBB, 0xBF];
const UTF16LE_BOM = [0xFF, 0xFE];
const UTF16BE_BOM = [0xFE, 0xFF];

export function decodeText(bytes: Uint8Array): DecodedText {
    if (startsWith(bytes, UTF8_BOM)) {
        const text = strict('utf-8', bytes.subarray(3));
        if (text !== null) {
            return { text, encoding: 'utf-8', bom: true, lossless: true };
        }
        // A UTF-8 BOM over bytes that are not UTF-8: read the whole file, BOM included, as
        // Windows-1252, which still writes back byte for byte.
    } else if (startsWith(bytes, UTF16LE_BOM) || startsWith(bytes, UTF16BE_BOM)) {
        const encoding: TextEncodingName = bytes[0] === 0xFF ? 'utf-16le' : 'utf-16be';
        const body = bytes.subarray(2);
        const text = strict(encoding, body);
        return text !== null
            ? { text, encoding, bom: true, lossless: true }
            : { text: new TextDecoder(encoding, { ignoreBOM: true }).decode(body), encoding, bom: true, lossless: false };
    } else {
        const text = strict('utf-8', bytes);
        if (text !== null) {
            return { text, encoding: 'utf-8', bom: false, lossless: true };
        }
    }
    return { text: new TextDecoder('windows-1252').decode(bytes), encoding: 'windows-1252', bom: false, lossless: true };
}

/** The bytes to store for `text`, in the encoding it was read in. Throws `UnencodableText`
 *  for a character Windows-1252 has no byte for. */
export function encodeText(text: string, encoding: TextEncodingName, bom: boolean): Uint8Array {
    switch (encoding) {
        case 'utf-8': {
            const body = new TextEncoder().encode(text);
            return bom ? concatBytes([Uint8Array.from(UTF8_BOM), body]) : body;
        }
        case 'utf-16le':
        case 'utf-16be': {
            const little = encoding === 'utf-16le';
            const offset = bom ? 2 : 0;
            const out = new Uint8Array(offset + text.length * 2);
            if (bom) {
                out.set(little ? UTF16LE_BOM : UTF16BE_BOM);
            }
            const view = new DataView(out.buffer);
            for (let i = 0; i < text.length; i++) {
                view.setUint16(offset + i * 2, text.charCodeAt(i), little);
            }
            return out;
        }
        case 'windows-1252': {
            const remapped = windows1252Remapped();
            const out = new Uint8Array(text.length);
            for (let i = 0; i < text.length; i++) {
                const code = text.charCodeAt(i);
                // Every code below 0x100 is its own byte except the 27 the decoder maps elsewhere.
                const byte = code < 0x100 && !WINDOWS_1252_MOVED.has(code) ? code : remapped.get(code);
                if (byte === undefined) {
                    throw new UnencodableText(String.fromCodePoint(text.codePointAt(i)), encoding);
                }
                out[i] = byte;
            }
            return out;
        }
    }
}

export function encodingLabel(encoding: TextEncodingName, bom: boolean): string {
    switch (encoding) {
        case 'utf-8': return bom ? 'UTF-8 with BOM' : 'UTF-8';
        case 'utf-16le': return 'UTF-16 LE';
        case 'utf-16be': return 'UTF-16 BE';
        case 'windows-1252': return 'Windows-1252';
    }
}

/** The text, or null where the bytes are not valid in that encoding. */
function strict(encoding: TextEncodingName, bytes: Uint8Array): string | null {
    try {
        return new TextDecoder(encoding, { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch {
        return null;
    }
}

function startsWith(bytes: Uint8Array, prefix: number[]): boolean {
    return bytes.length >= prefix.length && prefix.every((b, i) => bytes[i] === b);
}

/** The bytes 0x80–0x9F the decoder turns into another character (€, smart quotes, …), so
 *  their own code points are no Windows-1252 character. */
const WINDOWS_1252_MOVED = new Set<number>();
let windows1252: Map<number, number> | undefined;

/** Code point to byte for the characters the decoder moved, built from the browser's own decoder
 *  so encoding is its exact inverse. */
function windows1252Remapped(): Map<number, number> {
    if (!windows1252) {
        const decoder = new TextDecoder('windows-1252');
        windows1252 = new Map();
        for (let byte = 0x80; byte < 0xA0; byte++) {
            const code = decoder.decode(new Uint8Array([byte])).charCodeAt(0);
            if (code !== byte) {
                windows1252.set(code, byte);
                WINDOWS_1252_MOVED.add(byte);
            }
        }
    }
    return windows1252;
}
