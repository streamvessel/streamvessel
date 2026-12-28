import { keepBothName } from './keep-both-name';

describe('keepBothName', () => {
    it('numbers the name before its extension', () => {
        expect(keepBothName('report.pdf', new Set(['report.pdf']))).toBe('report (1).pdf');
    });

    it('takes the first number nothing holds', () => {
        expect(keepBothName('a.txt', new Set(['a.txt', 'a (1).txt', 'a (2).txt']))).toBe('a (3).txt');
    });

    it('counts on from a number already there rather than nesting one', () => {
        expect(keepBothName('a (1).txt', new Set(['a (1).txt']))).toBe('a (2).txt');
    });

    it('numbers a name without an extension, and a dotfile, at the end', () => {
        expect(keepBothName('Makefile', new Set())).toBe('Makefile (1)');
        expect(keepBothName('.env', new Set())).toBe('.env (1)');
    });

    it('keeps only the last extension apart', () => {
        expect(keepBothName('logs.tar.gz', new Set())).toBe('logs.tar (1).gz');
    });

    it('compares case-sensitively, as S3 keys are', () => {
        expect(keepBothName('a.txt', new Set(['A (1).txt']))).toBe('a (1).txt');
    });
});
