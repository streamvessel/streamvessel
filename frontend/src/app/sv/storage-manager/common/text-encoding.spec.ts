import { decodeText, encodeText, encodingLabel, UnencodableText } from './text-encoding';

describe('text-encoding', () => {
    const roundTrip = (bytes: Uint8Array) => {
        const decoded = decodeText(bytes);
        return encodeText(decoded.text, decoded.encoding, decoded.bom);
    };

    it('reads plain UTF-8 as UTF-8, without a BOM', () => {
        const bytes = new TextEncoder().encode('héllo — 日本');
        expect(decodeText(bytes)).toEqual({ text: 'héllo — 日本', encoding: 'utf-8', bom: false, lossless: true });
        expect(roundTrip(bytes)).toEqual(bytes);
    });

    it('keeps a UTF-8 BOM out of the text and writes it back', () => {
        const bytes = new Uint8Array([0xEF, 0xBB, 0xBF, 0x68, 0x69]);
        const decoded = decodeText(bytes);
        expect(decoded.text).toBe('hi');
        expect(decoded.bom).toBe(true);
        expect(encodingLabel(decoded.encoding, decoded.bom)).toBe('UTF-8 with BOM');
        expect(roundTrip(bytes)).toEqual(bytes);
    });

    // "café ü €" as Latin-1/Windows-1252: é, ü and € are single bytes that are not UTF-8.
    const latin1 = new Uint8Array([0x63, 0x61, 0x66, 0xE9, 0x20, 0xFC, 0x20, 0x80]);

    it('reads bytes that are not UTF-8 as Windows-1252, with no replacement character', () => {
        const decoded = decodeText(latin1);
        expect(decoded).toEqual({ text: 'café ü €', encoding: 'windows-1252', bom: false, lossless: true });
    });

    it('writes a Latin-1 file back without changing a byte', () => {
        expect(roundTrip(latin1)).toEqual(latin1);
    });

    it('writes back every one of the 256 bytes, the undefined ones included', () => {
        // 0xFF last keeps the run from looking like a BOM.
        const every = new Uint8Array(256).map((_, i) => (i + 1) % 256);
        expect(decodeText(every).encoding).toBe('windows-1252');
        expect(roundTrip(every)).toEqual(every);
    });

    it('refuses a character Windows-1252 cannot hold, naming it', () => {
        const encode = () => encodeText('日', 'windows-1252', false);
        expect(encode).toThrow(UnencodableText);
        expect(encode).toThrow(expect.objectContaining({ character: '日' }));
    });

    it('reads UTF-16 LE and BE by their BOM and writes them back', () => {
        const le = new Uint8Array([0xFF, 0xFE, 0x68, 0x00, 0x69, 0x00]);
        const be = new Uint8Array([0xFE, 0xFF, 0x00, 0x68, 0x00, 0x69]);
        expect(decodeText(le)).toEqual({ text: 'hi', encoding: 'utf-16le', bom: true, lossless: true });
        expect(decodeText(be)).toEqual({ text: 'hi', encoding: 'utf-16be', bom: true, lossless: true });
        expect(roundTrip(le)).toEqual(le);
        expect(roundTrip(be)).toEqual(be);
    });

    it('marks UTF-16 that does not decode as lossy, so it is never saved', () => {
        // An odd byte count cannot be UTF-16.
        const decoded = decodeText(new Uint8Array([0xFF, 0xFE, 0x68, 0x00, 0x69]));
        expect(decoded.encoding).toBe('utf-16le');
        expect(decoded.lossless).toBe(false);
    });

    it('reads a UTF-8 BOM over bytes that are not UTF-8 as Windows-1252, BOM and all', () => {
        const bytes = new Uint8Array([0xEF, 0xBB, 0xBF, 0xE9]);
        const decoded = decodeText(bytes);
        expect(decoded.encoding).toBe('windows-1252');
        expect(decoded.bom).toBe(false);
        expect(roundTrip(bytes)).toEqual(bytes);
    });
});
