import { decodeContentDisposition, isContentDisposition } from './content-disposition';

const CJK_DUAL = 'attachment; filename="__.mp4"; filename*=UTF-8\'\'%E6%97%A5%E6%9C%AC.mp4';

describe('isContentDisposition', () => {

    it('matches the header name whatever its case', () => {
        expect(isContentDisposition('Content-Disposition')).toBe(true);
        expect(isContentDisposition('content-disposition')).toBe(true);
    });

    it('matches nothing else', () => {
        expect(isContentDisposition('Content-Type')).toBe(false);
        expect(isContentDisposition('')).toBe(false);
    });
});

describe('decodeContentDisposition', () => {

    it('replaces the dual form with the decoded filename', () => {
        expect(decodeContentDisposition(CJK_DUAL)).toBe('attachment; filename="日本.mp4"');
    });

    it('adds a filename when only the encoded one is present', () => {
        expect(decodeContentDisposition('attachment; filename*=UTF-8\'\'%E6%97%A5.mp4'))
            .toBe('attachment; filename="日.mp4"');
    });

    it('replaces an unquoted fallback', () => {
        expect(decodeContentDisposition('attachment; filename=__.mp4; filename*=UTF-8\'\'%E6%97%A5.mp4'))
            .toBe('attachment; filename="日.mp4"');
    });

    it('keeps the disposition type and the other parameters where they stood', () => {
        expect(decodeContentDisposition('inline; name="f"; filename="_.mp4"; filename*=UTF-8\'\'%E6%97%A5.mp4; size=123'))
            .toBe('inline; name="f"; filename="日.mp4"; size=123');
    });

    it('takes the plain parameter slot, not the encoded one', () => {
        expect(decodeContentDisposition('attachment; filename*=UTF-8\'\'%E6%97%A5.mp4; size=123; filename="_.mp4"'))
            .toBe('attachment; size=123; filename="日.mp4"');
    });

    it('does not split on a semicolon inside the quoted fallback', () => {
        expect(decodeContentDisposition('attachment; filename="a;b.mp4"; filename*=UTF-8\'\'%E6%97%A5.mp4'))
            .toBe('attachment; filename="日.mp4"');
        expect(decodeContentDisposition('attachment; filename="a\\";b.mp4"; filename*=UTF-8\'\'%E6%97%A5.mp4'))
            .toBe('attachment; filename="日.mp4"');
    });

    it('escapes a quote and a backslash in the decoded name', () => {
        expect(decodeContentDisposition('attachment; filename*=UTF-8\'\'%E6%97%A5%22%5C.mp4'))
            .toBe('attachment; filename="日\\"\\\\.mp4"');
    });

    it('accepts a lower-case charset token', () => {
        expect(decodeContentDisposition('attachment; filename*=utf-8\'\'%E6%97%A5.mp4'))
            .toBe('attachment; filename="日.mp4"');
    });

    it('drops the language tag with the parameter it came on', () => {
        expect(decodeContentDisposition('attachment; filename*=UTF-8\'ja\'%E6%97%A5.mp4'))
            .toBe('attachment; filename="日.mp4"');
    });

    it('folds a name that needs a zero-width joiner or non-joiner', () => {
        const zwj = String.fromCodePoint(0x200d);
        const zwnj = String.fromCodePoint(0x200c);
        const woman = String.fromCodePoint(0x1f469);
        const laptop = String.fromCodePoint(0x1f4bb);

        expect(decodeContentDisposition('attachment; filename*=UTF-8\'\'%F0%9F%91%A9%E2%80%8D%F0%9F%92%BB.png'))
            .toBe(`attachment; filename="${woman}${zwj}${laptop}.png"`);
        expect(decodeContentDisposition('attachment; filename*=UTF-8\'\'mi%E2%80%8Cravam.txt'))
            .toBe(`attachment; filename="mi${zwnj}ravam.txt"`);
    });

    describe('returns the value untouched when', () => {

        const unchanged = (value: string) => expect(decodeContentDisposition(value)).toBe(value);

        it('there is no encoded parameter', () => {
            unchanged('attachment; filename="a.mp4"');
            unchanged('attachment');
            unchanged('');
        });

        it('there is more than one encoded parameter', () => {
            unchanged('attachment; filename*=UTF-8\'\'%41; filename*=UTF-8\'\'%42');
        });

        it('the parameter name only ends in filename', () => {
            unchanged('attachment; xfilename*=UTF-8\'\'%E6%97%A5.mp4');
        });

        it('the parameter is an RFC 2231 continuation', () => {
            unchanged('attachment; filename*0*=UTF-8\'\'%E6%97%A5; filename*1*=.mp4');
            unchanged('attachment; filename*0*=UTF-8\'\'%E6%97%A5');
        });

        it('a continuation stands beside the encoded parameter', () => {
            unchanged('attachment; filename*=UTF-8\'\'%E6%97%A5.mp4; filename*0*=UTF-8\'\'a');
            unchanged('attachment; filename*=UTF-8\'\'%E6%97%A5.mp4; filename*1=x');
        });

        it('the encoded text is inside a quoted string', () => {
            unchanged('attachment; filename="a filename*=UTF-8\'\'x.mp4"');
            unchanged('attachment; foo="a; filename*=UTF-8\'\'%41"');
        });

        it('the charset is not UTF-8', () => {
            unchanged('attachment; filename*=ISO-8859-1\'\'Gr%FC%DFe.mp4');
            // Valid UTF-8 percent-encoding under a non-UTF-8 charset: the only shape that
            // reaches the charset check rather than dying in decodeURIComponent.
            unchanged('attachment; filename*=ISO-8859-1\'\'Gr%C3%BC%C3%9Fe.mp4');
        });

        it('the ext-value has no charset delimiters', () => {
            unchanged('attachment; filename*=justtext.mp4');
        });

        it('the percent-encoding is broken', () => {
            unchanged('attachment; filename*=UTF-8\'\'%E6%97');
        });

        it('there is more than one plain filename', () => {
            unchanged('attachment; filename*=UTF-8\'\'%E6%97%A5.mp4; filename=x; filename=y');
        });

        it('the decoded name is empty or only whitespace', () => {
            unchanged('attachment; filename*=UTF-8\'\'');
            unchanged('attachment; filename*=UTF-8\'\'%20');
        });

        it('the decoded name carries an invisible or bidi format character', () => {
            unchanged('attachment; filename*=UTF-8\'\'photo%D8%9Cgpj.exe');
            unchanged('attachment; filename*=UTF-8\'\'a%E2%80%8Bb.mp4');
            unchanged('attachment; filename*=UTF-8\'\'photo%EF%BB%BF.exe');
            unchanged('attachment; filename*=UTF-8\'\'a%E2%81%A0b.mp4');
            unchanged('attachment; filename*=UTF-8\'\'a%C2%ADb.mp4');
        });

        it('the decoded name carries a line or paragraph separator', () => {
            unchanged('attachment; filename*=UTF-8\'\'a%E2%80%A8b.mp4');
            unchanged('attachment; filename*=UTF-8\'\'a%E2%80%A9b.mp4');
        });

        it('the decoded name carries a control character', () => {
            unchanged('attachment; filename*=UTF-8\'\'a%09b.mp4');
            unchanged('attachment; filename*=UTF-8\'\'a%00b.mp4');
            unchanged('attachment; filename*=UTF-8\'\'a%7Fb.mp4');
        });

        it('the decoded name carries a C1 character', () => {
            unchanged('attachment; filename*=UTF-8\'\'a%C2%9Fb.mp4');
        });

        it('the decoded name carries a bidi override', () => {
            unchanged('attachment; filename*=UTF-8\'\'photo%E2%80%AEgpj.exe');
        });
    });

    it('passes a non-string through as it arrived', () => {
        expect(decodeContentDisposition(1234)).toBe(1234);
        expect(decodeContentDisposition(undefined)).toBeUndefined();
        expect(decodeContentDisposition(null)).toBeNull();
    });
});
