package com.streamvessel.be.service.comparison;

/**
 * What comparing two files found.
 *
 * @param whyNotComparable null when the two were diffed as text
 * @param identical        the bytes are equal; null when a side was not read whole
 * @param sameETag         the two ETags are equal, as a fact and not a verdict; null when a side has none
 * @param diff             the line diff, or for TOO_DIFFERENT its line counts; null otherwise
 */
public record ObjectComparison(
        NotComparable whyNotComparable, Boolean identical, Boolean sameETag, TextDiffResult diff) {

    /** Why two files could not be diffed as text. */
    public enum NotComparable {
        /** A side is not UTF-8 text, or is declared a type that is not text. */
        NOT_TEXT,
        /** A side is over the byte ceiling. */
        TOO_LARGE,
        /** The diff ran past its budget of edits, lines or time. */
        TOO_DIFFERENT
    }
}
