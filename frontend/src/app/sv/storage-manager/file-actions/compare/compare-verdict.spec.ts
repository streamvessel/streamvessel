import { SideContent } from './compare-reader';
import { cardVerdict, compareView } from './compare-verdict';

const bytes = (...values: number[]) => Uint8Array.from(values);
const text = (value: string, raw = new TextEncoder().encode(value)): SideContent =>
    ({ kind: 'text', text: value, bytes: raw, encoding: 'utf-8', bom: false });

describe('compare verdicts', () => {
    it('diffs two texts', () => {
        expect(compareView(text('a\n'), text('b\n'))).toEqual({ kind: 'diff', left: 'a\n', right: 'b\n', bytesNote: null });
    });

    it('says the text is identical and the encoding differs when only the bytes do', () => {
        const withBom = text('a\n', bytes(0xEF, 0xBB, 0xBF, 0x61, 0x0A));
        expect(compareView(text('a\n'), withBom)).toEqual(expect.objectContaining({ kind: 'diff', bytesNote: 'encoding' }));
        // Monaco compares lines without their endings, so CRLF against LF shows no change of its own.
        expect(compareView(text('x\r\ny\r\n'), text('x\ny\n'))).toEqual(expect.objectContaining({ bytesNote: 'line-endings' }));
        expect(compareView(text('x\r\ny\n'), text('x\nz\n'))).toEqual(expect.objectContaining({ bytesNote: null }));
    });

    it('calls two files identical only when both were read and compared', () => {
        expect(cardVerdict({ kind: 'bytes', bytes: bytes(1, 2) }, { kind: 'bytes', bytes: bytes(1, 2) })).toBe('identical');
        expect(cardVerdict({ kind: 'bytes', bytes: bytes(1, 2) }, { kind: 'bytes', bytes: bytes(1, 3) })).toBe('differ');
        expect(cardVerdict({ kind: 'bytes', bytes: bytes(1, 2) }, text('ab'))).toBe('differ');
    });

    it('cannot tell when a side was not read, unless the stored sizes differ', () => {
        expect(cardVerdict({ kind: 'too-large' }, { kind: 'too-large' }, { left: 9, right: 9 })).toBe('unknown');
        // A listed size the read disproved (an LFS pointer's) says nothing about the contents.
        expect(cardVerdict({ kind: 'too-large', listedSizeWrong: true }, { kind: 'too-large' }, { left: 130, right: 20_000_000 }))
            .toBe('unknown');
        expect(cardVerdict({ kind: 'too-large' }, { kind: 'too-large' }, { left: 130, right: 20_000_000 })).toBe('differ');
        expect(cardVerdict({ kind: 'too-large' }, { kind: 'too-large' })).toBe('unknown');
        expect(cardVerdict({ kind: 'too-large' }, { kind: 'bytes', bytes: bytes(1) }, { left: 9 })).toBe('differ');
        expect(cardVerdict({ kind: 'unread', reason: 'no' }, { kind: 'bytes', bytes: bytes(1) })).toBe('unknown');
    });

    it('shows the remedy for a side the browser refused, not a verdict', () => {
        const failure = {} as never;
        expect(compareView({ kind: 'blocked', failure }, text('a'))).toEqual({ kind: 'blocked' });
    });
});
