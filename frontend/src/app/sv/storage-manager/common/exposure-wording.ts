import { ExposureSummary } from '../service/maintenance-result.store';
import { ExposureVerdict } from '../service/dto/bucket-exposure';

/** The "N of M buckets can be read by anyone" clause — the *only* place in the codebase allowed
 *  to compose it. It has recurred as a false-precision defect three times (the Maintenance
 *  card's public-bucket paragraph, twice, and the Connections-row chip's tooltip/aria-label)
 *  because it was written out three times, each with its own denominator. Extracting it here is
 *  what stops a fourth: `S3ConnectionsComponent.exposureLabel` and the Maintenance card's
 *  template both compose from this module, and nothing else composes this sentence.
 *
 *  The rule that must hold wherever this is read: no number appears as the denominator of "can
 *  be read by anyone" unless the run actually read it. `checked + unknown` — what the run
 *  reached — is that denominator, always. `summary.ofBuckets`, the connection's real bucket
 *  count on a capped run, never appears in this sentence at all; it is disclosed by
 *  `cappedNote`, as a sentence of its own that every caller appends last.
 *
 *  The one other place `ofBuckets` composes a sentence — the save-time toast's `Checked
 *  ${report.buckets.length} of ${report.ofBuckets} buckets — open Maintenance to check the
 *  rest.` in `S3ConnectionsComponent.showExposureToast` — already satisfies that same rule (its
 *  verb is "Checked", not "can be read by anyone"), already puts that disclosure in a trailing
 *  sentence of its own, and reads `ExposureReport.ofBuckets` off the single emission rather
 *  than a stored `ExposureSummary`, so it is untouched by this module. It is also the shape
 *  this module follows.
 *
 *  No trailing punctuation: the Maintenance card appends `:` and the bucket-name list itself
 *  (`bucket-exposure.component.html`) and only then `cappedNote`; the Connections-row
 *  tooltip/aria-label reads the two joined by `exposureSentence`. */
export function publicMessage(summary: ExposureSummary): string {
    const reached = summary.checked + summary.unknown;
    const unchecked = summary.unknown > 0 ? `, ${summary.unknown} could not be checked` : '';
    return `${summary.publicBuckets.length} of ${reached} buckets can be read by anyone${unchecked}`;
}

/** The zero-public-buckets sentence, covering all three shapes an empty `publicBuckets` can
 *  mean: nothing public and every reached bucket was actually decided; nothing public but some
 *  readings could not be taken; and — the shape this function exists to keep honest —
 *  `checked === 0`, where no bucket the run reached was ever decided one way or the other, so
 *  there is nothing here to call clean. That last branch never starts with "No public buckets":
 *  the central rule is that a probe that does not complete reads `unknown`, never `private`, and
 *  a sentence that opens with "No public buckets" reads as exactly the reassurance a wholly
 *  `unknown` run must not give.
 *
 *  Never reports a number larger than `checked + unknown` (what the run actually reached) as
 *  having been checked or answered — `summary.ofBuckets`, the connection's real bucket count on
 *  a capped run, has no place in this sentence either. A caller rendering this for a capped run
 *  appends `cappedNote` after it, or "No public buckets" reads as an all-clear over a
 *  connection most of whose buckets were never asked about. */
export function noPublicMessage(summary: ExposureSummary): string {
    const reached = summary.checked + summary.unknown;
    if (summary.checked === 0) {
        return reached === 0
            ? 'Nothing could be checked.'
            : `Nothing could be checked — ${reached} buckets gave no answer.`;
    }
    if (summary.unknown === 0) {
        return `No public buckets — ${summary.checked} buckets checked.`;
    }
    return `No public buckets — ${summary.checked} of ${reached} checked, ${summary.unknown} could not be checked.`;
}

/** The capped run's disclosure, as a sentence of its own — empty when the run was not capped.
 *
 *  It is a whole sentence, not a clause, because the Maintenance card appends `: <bucket names>.`
 *  to `publicMessage`: a cap clause living inside that sentence put the colon-introduced list
 *  behind it, so the names read as an enumeration of what was *checked* rather than of what is
 *  public — at exactly the moment the run's own incompleteness is being disclosed. Appending it
 *  last, after the list's full stop, is the only arrangement where neither branch's punctuation
 *  can capture it.
 *
 *  It deliberately repeats no count of its own. `publicMessage`/`noPublicMessage` have already
 *  said how many buckets the run reached, so naming only the connection's total reads cleanly
 *  after either one and leaves exactly one denominator on screen for "can be read by anyone". */
export function cappedNote(summary: ExposureSummary): string {
    return summary.ofBuckets === undefined
        ? ''
        : `The connection has ${summary.ofBuckets} buckets; the rest were not checked.`;
}

/** The whole public-exposure reading as one string, for a caller with nowhere to put a second
 *  sentence — the Connections-row chip's tooltip and aria-label, which are single attributes.
 *  The card does not use this: it has the bucket-name list to place between the two sentences. */
export function exposureSentence(summary: ExposureSummary): string {
    const sentence = publicMessage(summary);
    return summary.ofBuckets === undefined ? sentence : `${sentence}. ${cappedNote(summary)}`;
}

/** What a bucket's badge in the bucket selector says about its last exposure check. */
// Public is warning orange, not red: red reads as an error, and nothing failed.
export const EXPOSURE_BADGE: Record<ExposureVerdict, { label: string; severity: 'warn' | 'success' | 'secondary'; icon: string; tooltip: string }> = {
    public: { label: 'Public', severity: 'warn', icon: 'pi pi-globe', tooltip: 'Anyone can read this bucket, as of the last exposure check' },
    private: { label: 'Private', severity: 'success', icon: 'pi pi-lock', tooltip: 'Only your keys can read this bucket, as of the last exposure check' },
    unknown: { label: 'Not sure', severity: 'secondary', icon: 'pi pi-question-circle', tooltip: 'The last exposure check could not tell who can read this bucket' },
};
