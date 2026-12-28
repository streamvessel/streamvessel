import { looksBinary, looksBinaryText } from './content-sniff';

const utf8 = (text: string) => new TextEncoder().encode(text);

describe('looksBinary', () => {

    it('passes ASCII and multi-byte UTF-8 text', () => {
        expect(looksBinary(utf8('hello, world\n'))).toBe(false);
        expect(looksBinary(utf8('Grüße, 東京, emoji 🎉\n'.repeat(50)))).toBe(false);
        expect(looksBinary(new Uint8Array())).toBe(false);
    });

    it('calls any NUL byte binary', () => {
        expect(looksBinary(new Uint8Array([0x68, 0x69, 0x00, 0x21]))).toBe(true);
    });

    // xlsx, docx, epub: a zip starts "PK\x03\x04" and soon has NULs.
    it('calls a zip header binary', () => {
        expect(looksBinary(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00]))).toBe(true);
    });

    it('calls mostly undecodable bytes binary, and a stray one text', () => {
        const noisy = new Uint8Array(100).map((_, i) => i % 4 === 0 ? 0xff : 0x61);
        expect(looksBinary(noisy)).toBe(true);
        const latin1 = new Uint8Array([...utf8('a'.repeat(98)), 0xe9, 0x61]);
        expect(looksBinary(latin1)).toBe(false);
    });

    // The sample ends where the read did, which may be inside a character.
    it('does not count a multi-byte character cut off at the end', () => {
        const cut = utf8('é'.repeat(4)).subarray(0, 7);
        expect(looksBinary(cut)).toBe(false);
    });
});

describe('looksBinaryText', () => {
    it('reads NULs and replacement characters in text already decoded', () => {
        expect(looksBinaryText('plain text')).toBe(false);
        expect(looksBinaryText('')).toBe(false);
        expect(looksBinaryText('PK\u0003\u0004\u0000')).toBe(true);
        expect(looksBinaryText('���ab')).toBe(true);
    });
});
