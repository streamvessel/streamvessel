package com.streamvessel.be.service.comparison;

/**
 * Two decoded texts to diff, and how to show the result.
 *
 * @param fromLabel        the "---" line's name for the from side
 * @param toLabel          the "+++" line's name for the to side
 * @param ignoreWhitespace lines equal but for whitespace at their ends or in its amount inside count as equal
 * @param context          unchanged lines shown around each change
 * @param maxDiffBytes     the most UTF-8 bytes the diff text may take; whole hunks past it are left out
 * @param summaryOnly      count the changes, render no diff text
 */
public record TextDiffRequest(
        String fromLabel,
        String toLabel,
        DecodedText from,
        DecodedText to,
        boolean ignoreWhitespace,
        int context,
        int maxDiffBytes,
        boolean summaryOnly) {

    TextDiffRequest(DecodedText from, DecodedText to, ComparisonSettings settings) {
        this(
                settings.fromLabel(),
                settings.toLabel(),
                from,
                to,
                settings.ignoreWhitespace(),
                settings.context(),
                settings.maxDiffBytes(),
                settings.summaryOnly());
    }
}
