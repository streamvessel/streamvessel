import { delimiterOf, parseDelimited } from './delimited-text';

describe('delimited text', () => {
    describe('parseDelimited', () => {
        it('splits rows and fields', () => {
            expect(parseDelimited('a,b\n1,2\n', ',')).toEqual({ rows: [['a', 'b'], ['1', '2']], columns: 2, truncated: false });
        });

        it('reads quoted delimiters, line breaks and doubled quotes', () => {
            expect(parseDelimited('"a,b","line\r\nbreak","say ""hi"""\r\nx', ',').rows)
                .toEqual([['a,b', 'line\r\nbreak', 'say "hi"'], ['x']]);
        });

        it('drops a byte order mark and keeps empty fields', () => {
            expect(parseDelimited('﻿a,,c\n,', ',').rows).toEqual([['a', '', 'c'], ['', '']]);
        });

        it('ends a row on a lone carriage return', () => {
            expect(parseDelimited('a\rb', ',').rows).toEqual([['a'], ['b']]);
        });

        it('keeps a last row that is only an empty quoted field', () => {
            expect(parseDelimited('a\n""', ',').rows).toEqual([['a'], ['']]);
        });

        it('runs an unclosed quote to the end', () => {
            expect(parseDelimited('a,"b\nc', ',').rows).toEqual([['a', 'b\nc']]);
        });

        it('takes a quote inside a field as text', () => {
            expect(parseDelimited('5" disk,x', ',').rows).toEqual([['5" disk', 'x']]);
        });

        it('stops at the row and column limits and says so', () => {
            expect(parseDelimited('1\n2\n3\n', ',', 2)).toEqual({ rows: [['1'], ['2']], columns: 1, truncated: true });
            expect(parseDelimited('1\n2\n', ',', 2).truncated).toBe(false);
            expect(parseDelimited('a,b,c', ',', 10, 2)).toEqual({ rows: [['a', 'b']], columns: 2, truncated: true });
        });

        it('reads nothing from empty text', () => {
            expect(parseDelimited('', ',')).toEqual({ rows: [], columns: 0, truncated: false });
        });
    });

    describe('delimiterOf', () => {
        it('reads TSV by tabs', () => {
            expect(delimiterOf('tsv', 'a,b,c')).toBe('\t');
        });

        it('picks the most common separator on the first line of a CSV, outside quotes', () => {
            expect(delimiterOf('csv', 'a,b,c')).toBe(',');
            expect(delimiterOf('csv', 'name;price\n"1,5";2')).toBe(';');
            expect(delimiterOf('csv', '"a;b;c",d\n')).toBe(',');
            expect(delimiterOf('csv', 'single')).toBe(',');
            expect(delimiterOf('csv', '"Customer\nname";Amount\nAlice;10')).toBe(';');
        });
    });
});
