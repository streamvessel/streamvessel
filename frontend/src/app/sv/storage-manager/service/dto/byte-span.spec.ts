import { answersSpan, rangeHeader } from './byte-span';

describe('byte-span', () => {

    it('writes the Range header with an inclusive end', () => {
        expect(rangeHeader({ start: 10, end: 20 })).toBe('bytes=10-19');
        expect(rangeHeader({ suffix: 22 })).toBe('bytes=-22');
    });

    it('accepts a 206, and a 200 only when the whole object was what was asked for', () => {
        expect(answersSpan({ start: 5, end: 9 }, 206, 4)).toBe(true);
        // A server that ignored Range: the whole object, not the part.
        expect(answersSpan({ start: 5, end: 9 }, 200, 1000)).toBe(false);
        expect(answersSpan({ start: 0, end: 100 }, 200, 50)).toBe(true);
        // A suffix longer than the object is the whole object.
        expect(answersSpan({ suffix: 100 }, 200, 40)).toBe(true);
        expect(answersSpan({ suffix: 100 }, 200, 400)).toBe(false);
        expect(answersSpan({ suffix: 100 }, 200, undefined)).toBe(false);
        expect(answersSpan({ suffix: 100 }, 404, 0)).toBe(false);
    });
});
