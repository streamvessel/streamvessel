package com.streamvessel.be.service.comparison;

import java.util.List;

/**
 * What a line diff found.
 *
 * @param tooDifferent   the diff stopped at its budget (edits, lines or time); only the line counts are set
 * @param fromLines      lines on the from side
 * @param toLines        lines on the to side
 * @param linesAdded     lines only on the to side
 * @param linesRemoved   lines only on the from side
 * @param hunks          changed regions with their context
 * @param hunksShown     how many of them the diff text holds
 * @param onlyDiffersIn  when the texts are the same but for these, the kinds of difference; else null
 * @param diff           a unified diff, or null when not rendered
 * @param truncated      whole hunks were left out to keep the diff under its byte cap
 * @param note           one sentence on anything a reader of the counts would not guess, or null
 */
public record TextDiffResult(
        boolean tooDifferent,
        int fromLines,
        int toLines,
        int linesAdded,
        int linesRemoved,
        int hunks,
        int hunksShown,
        List<TextDifference> onlyDiffersIn,
        String diff,
        boolean truncated,
        String note) {

    /** Two texts equal line for line: no change, and an empty diff unless none is rendered. */
    static TextDiffResult identical(int lines, boolean summaryOnly) {
        return new TextDiffResult(false, lines, lines, 0, 0, 0, 0, null, summaryOnly ? null : "", false, null);
    }

    static TextDiffResult tooDifferent(int fromLines, int toLines, String note) {
        return new TextDiffResult(true, fromLines, toLines, 0, 0, 0, 0, null, null, false, note);
    }
}
