import { cappedNote, exposureSentence, noPublicMessage, publicMessage } from './exposure-wording';

// This defect (a "can be read by anyone" clause reporting the connection's whole bucket count
// as if the run had read it) recurred three times across three call sites before the clause was
// extracted into this one module — see the doc comments there. These are the tests that pin the
// fix at its one remaining source.
describe('publicMessage', () => {
    it('says everything reached was actually decided, uncapped', () => {
        expect(publicMessage({ checkedAt: '', publicBuckets: ['a'], checked: 5, unknown: 0 }))
            .toBe('1 of 5 buckets can be read by anyone');
    });

    it('says how many could not be checked, alongside how many were', () => {
        expect(publicMessage({ checkedAt: '', publicBuckets: ['a'], checked: 9, unknown: 3 }))
            .toBe('1 of 12 buckets can be read by anyone, 3 could not be checked');
    });

    // Round 4: the cap disclosure left this sentence entirely. It used to trail it as a clause
    // (`; only 25 of 312 buckets were checked`), which put it between "can be read by anyone"
    // and the `: <bucket names>` the Maintenance card appends — so the names enumerated what was
    // checked rather than what is public. `cappedNote` is that disclosure now; this sentence
    // says nothing about `ofBuckets` at all.
    it('says nothing of a capped run\'s scope — that is cappedNote\'s sentence', () => {
        const message = publicMessage({
            checkedAt: '', publicBuckets: ['a'], checked: 25, unknown: 0, ofBuckets: 312,
        });

        expect(message).toBe('1 of 25 buckets can be read by anyone');
        expect(message).not.toContain('312');
    });

    it('still counts only what the run reached when the run was both capped and partly unknown', () => {
        const message = publicMessage({
            checkedAt: '', publicBuckets: ['a'], checked: 9, unknown: 3, ofBuckets: 312,
        });

        expect(message).toBe('1 of 12 buckets can be read by anyone, 3 could not be checked');
        expect(message).not.toContain('312');
    });
});

// Round 4: a sentence of its own, appended last by every caller — never a clause inside the
// sentence the Maintenance card's colon and bucket-name list attach to.
describe('cappedNote', () => {
    it('is empty when the run was not capped', () => {
        expect(cappedNote({ checkedAt: '', publicBuckets: ['a'], checked: 5, unknown: 0 })).toBe('');
    });

    it('discloses the connection\'s whole bucket count, and that the rest went unchecked', () => {
        expect(cappedNote({ checkedAt: '', publicBuckets: ['a'], checked: 25, unknown: 0, ofBuckets: 312 }))
            .toBe('The connection has 312 buckets; the rest were not checked.');
    });

    // Deliberately repeats no count of the run's own: whichever sentence precedes it has
    // already given one, and a second would leave two denominators on screen.
    it('repeats no count the sentence before it already gave', () => {
        expect(cappedNote({ checkedAt: '', publicBuckets: ['a'], checked: 25, unknown: 0, ofBuckets: 312 }))
            .not.toContain('25');
    });
});

// What the Connections-row chip reads: one attribute has nowhere to put a second sentence, so
// the two are joined here rather than at the call site.
describe('exposureSentence', () => {
    // Byte-for-byte the string two e2e specs assert on the chip's aria-label
    // (`e2e/specs/bucket-exposure.spec.ts`, `e2e/specs/web/bucket-exposure.spec.ts`).
    it('is the public sentence alone when the run was not capped', () => {
        expect(exposureSentence({ checkedAt: '', publicBuckets: ['a'], checked: 1, unknown: 0 }))
            .toBe('1 of 1 buckets can be read by anyone');
        expect(exposureSentence({ checkedAt: '', publicBuckets: ['a'], checked: 2, unknown: 0 }))
            .toBe('1 of 2 buckets can be read by anyone');
    });

    it('follows it with the capped disclosure as a second sentence', () => {
        const sentence = exposureSentence({
            checkedAt: '', publicBuckets: ['a'], checked: 25, unknown: 0, ofBuckets: 312,
        });

        expect(sentence)
            .toBe('1 of 25 buckets can be read by anyone. The connection has 312 buckets; the rest were not checked.');
        expect(sentence).not.toContain('1 of 312');
    });
});

// §B1: the zero-public sentence is the one place the central rule ("a probe that does not
// complete reads unknown, never private; a 200 is not proof") was broken — the card's *default*
// state told a user everything was fine when it had proved nothing.
describe('noPublicMessage', () => {
    it('says everything reached was actually decided, uncapped', () => {
        expect(noPublicMessage({ checkedAt: '', publicBuckets: [], checked: 5, unknown: 0 }))
            .toBe('No public buckets — 5 buckets checked.');
    });

    it('says how many could not be checked, alongside how many were', () => {
        expect(noPublicMessage({ checkedAt: '', publicBuckets: [], checked: 9, unknown: 3 }))
            .toBe('No public buckets — 9 of 12 checked, 3 could not be checked.');
    });

    // The all-unknown case: every probe blocked, timed out, or unsupported. B1's exact failure
    // mode — must never open with "No public buckets".
    it('never reads as an all-clear when every reading was unknown', () => {
        const message = noPublicMessage({ checkedAt: '', publicBuckets: [], checked: 0, unknown: 25 });

        expect(message).toBe('Nothing could be checked — 25 buckets gave no answer.');
        expect(message).not.toContain('No public buckets');
    });

    it('says nothing was checked when nothing was reached at all', () => {
        expect(noPublicMessage({ checkedAt: '', publicBuckets: [], checked: 0, unknown: 0 }))
            .toBe('Nothing could be checked.');
    });

    // A capped run's `ofBuckets` is the connection's whole bucket count, not what the run
    // reached — the sentence must never report a number larger than checked + unknown as having
    // been checked or answered.
    it('never claims a capped run saw the connection\'s whole bucket count', () => {
        const message = noPublicMessage({
            checkedAt: '', publicBuckets: [], checked: 25, unknown: 0, ofBuckets: 312,
        });

        expect(message).toBe('No public buckets — 25 buckets checked.');
        expect(message).not.toContain('312');
    });
});
