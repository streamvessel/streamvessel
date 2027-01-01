package com.streamvessel.be.service.comparison;

import static org.assertj.core.api.Assertions.assertThat;

import java.nio.charset.StandardCharsets;
import java.util.stream.Collectors;
import java.util.stream.IntStream;
import org.junit.jupiter.api.Test;

/** The line diff on its own: its unified output, what it reports besides lines, and its bounds. */
class TextDiffTest {

    private static final long NO_DEADLINE = Long.MAX_VALUE;

    private static TextDiffResult diff(String from, String to) {
        return diff(from, to, 3, 64 * 1024, false);
    }

    private static TextDiffResult diff(
            String from, String to, int context, int maxDiffBytes, boolean ignoreWhitespace) {
        return TextDiff.compute(
                new TextDiffRequest(
                        "b/a.txt@v1", "b/a.txt", text(from), text(to), ignoreWhitespace, context, maxDiffBytes, false),
                System.nanoTime() + 10_000_000_000L);
    }

    private static DecodedText text(String text) {
        return DecodedText.of(text.getBytes(StandardCharsets.UTF_8));
    }

    private static String numbered(int lines) {
        return IntStream.rangeClosed(1, lines)
                .mapToObj(line -> "line " + line + "\n")
                .collect(Collectors.joining());
    }

    @Test
    void aChangedLineIsAUnifiedDiffWithThreeLinesOfContext() {
        String from = numbered(10);
        String to = from.replace("line 5\n", "line five\n");

        TextDiffResult result = diff(from, to);

        assertThat(result.diff())
                .isEqualTo("--- b/a.txt@v1\n+++ b/a.txt\n@@ -2,7 +2,7 @@\n line 2\n line 3\n line 4\n-line 5\n"
                        + "+line five\n line 6\n line 7\n line 8\n");
        assertThat(result.linesAdded()).isEqualTo(1);
        assertThat(result.linesRemoved()).isEqualTo(1);
        assertThat(result.hunks()).isEqualTo(1);
        assertThat(result.hunksShown()).isEqualTo(1);
        assertThat(result.onlyDiffersIn()).isNull();
    }

    @Test
    void anAddedFirstLineKeepsTheLineAfterItAsContext() {
        TextDiffResult result = diff("b\n", "a\nb\n");

        assertThat(result.diff()).isEqualTo("--- b/a.txt@v1\n+++ b/a.txt\n@@ -1 +1,2 @@\n+a\n b\n");
    }

    @Test
    void aFileEmptiedIsOneRemovedRange() {
        TextDiffResult result = diff("a\nb\n", "");

        assertThat(result.diff()).isEqualTo("--- b/a.txt@v1\n+++ b/a.txt\n@@ -1,2 +0,0 @@\n-a\n-b\n");
    }

    @Test
    void crlfOnlyChangesAreReportedInOnlyDiffersIn() {
        TextDiffResult result = diff("a\nb\nc\n", "a\r\nb\r\nc\r\n");

        assertThat(result.onlyDiffersIn()).containsExactly(TextDifference.LINE_ENDINGS);
        assertThat(result.hunks()).isZero();
        assertThat(result.linesAdded()).isZero();
    }

    @Test
    void trailingNewlineOnlyChangesAreReportedInOnlyDiffersIn() {
        TextDiffResult result = diff("a\nb\n", "a\nb");

        assertThat(result.onlyDiffersIn()).containsExactly(TextDifference.TRAILING_NEWLINE);
        assertThat(result.diff()).endsWith("-b\n+b\n\\ No newline at end of file\n");
    }

    @Test
    void bomOnlyChangesAreReportedInOnlyDiffersIn() {
        byte[] withBom = "\uFEFFa\nb\n".getBytes(StandardCharsets.UTF_8);
        TextDiffResult result = TextDiff.compute(
                new TextDiffRequest("from", "to", text("a\nb\n"), DecodedText.of(withBom), false, 3, 64 * 1024, false),
                NO_DEADLINE);

        assertThat(result.onlyDiffersIn()).containsExactly(TextDifference.BOM);
        assertThat(result.hunks()).isZero();
    }

    @Test
    void lineEndingsBesideRealChangesAreNotedNotHidden() {
        TextDiffResult result = diff("a\nb\n", "a\r\nc\r\n");

        assertThat(result.onlyDiffersIn()).isNull();
        assertThat(result.note()).contains("Line endings also differ");
        assertThat(result.linesRemoved()).isEqualTo(1);
    }

    @Test
    void aMinifiedOneLineFileShowsItsChangedRegion() {
        String start = "x".repeat(5_000);
        String end = "y".repeat(5_000);
        String from = start + "\"price\":9" + end;
        String to = start + "\"price\":12" + end;

        TextDiffResult result = diff(from, to);

        assertThat(result.diff()).contains("\"price\":9").contains("\"price\":12");
        assertThat(result.diff()).contains("…[4908 characters]").contains("more characters]");
        assertThat(result.diff().length()).isLessThan(2 * TextDiff.MAX_LINE_CHARS + 300);
    }

    @Test
    void truncationKeepsWholeHunksAndReportsHunksShown() {
        String from = numbered(200);
        String to = from;
        for (int line = 10; line <= 190; line += 20) {
            to = to.replace("line " + line + "\n", "changed " + line + "\n");
        }
        TextDiffResult whole = diff(from, to);
        String firstTwoHunks = whole.diff().substring(0, whole.diff().indexOf("@@ -47"));

        TextDiffResult cut = diff(from, to, 3, firstTwoHunks.getBytes(StandardCharsets.UTF_8).length + 10, false);

        assertThat(whole.hunks()).isEqualTo(10);
        assertThat(cut.hunks()).isEqualTo(10);
        assertThat(cut.hunksShown()).isEqualTo(2);
        assertThat(cut.truncated()).isTrue();
        assertThat(cut.diff()).isEqualTo(firstTwoHunks);
        assertThat(cut.linesAdded()).isEqualTo(10);
    }

    @Test
    void whitespaceOnlyChangesVanishUnderIgnoreWhitespace() {
        TextDiffResult result = diff("a  b\n c\n", "a b\nc\n", 3, 64 * 1024, true);

        assertThat(result.hunks()).isZero();
        assertThat(result.note()).contains("only in whitespace");
    }

    @Test
    void twoFullyDifferentFilesStopAtTheEditBudget() {
        String from = "a\n".repeat(20_000);
        String to = "b\n".repeat(20_000);

        TextDiffResult result = diff(from, to);

        assertThat(result.tooDifferent()).isTrue();
        assertThat(result.fromLines()).isEqualTo(20_000);
        assertThat(result.toLines()).isEqualTo(20_000);
        assertThat(result.diff()).isNull();
    }

    @Test
    void aSmallEditInABigFileIsTrimmedToTheChange() {
        String from = "same\n".repeat(30_000) + "old\n" + "same\n".repeat(30_000);
        String to = "same\n".repeat(30_000) + "new\n" + "same\n".repeat(30_000);

        TextDiffResult result = diff(from, to);

        assertThat(result.tooDifferent()).isFalse();
        assertThat(result.diff()).contains("@@ -29998,7 +29998,7 @@");
    }

    @Test
    void aPassedDeadlineStopsTheDiff() {
        TextDiffResult result = TextDiff.compute(
                new TextDiffRequest("from", "to", text("a\nb\n"), text("c\nd\n"), false, 3, 1024, false),
                System.nanoTime() - 1);

        assertThat(result.tooDifferent()).isTrue();
        assertThat(result.note()).contains("longer than this tool allows");
    }

    @Test
    void countingLinesAgreesWithSplittingThem() {
        for (String text : new String[] {"", "a", "a\n", "a\nb", "a\r\nb\r\n", "\n\n", "a\n\nb"}) {
            assertThat(TextDiff.Lines.count(text))
                    .as(text)
                    .isEqualTo(TextDiff.Lines.of(text).size());
        }
    }

    private static TextDiffResult diff(String from, String to, boolean ignoreWhitespace, int maxBytes) {
        return TextDiff.compute(
                new TextDiffRequest("from", "to", text(from), text(to), ignoreWhitespace, 3, maxBytes, false),
                Long.MAX_VALUE);
    }

    @Test
    void endingsMixedWithinAFileThatSwapAreNotedRatherThanSilent() {
        TextDiffResult result = diff("a\r\nb\n", "a\nb\r\n", false, 1024);

        assertThat(result.hunks()).isZero();
        assertThat(result.note()).contains("a line diff does not show");
    }

    @Test
    void ignoredWhitespaceIsNotedBesideDifferingLineEndings() {
        TextDiffResult result = diff("a b\nc\n", "a  b\r\nc\r\n", true, 1024);

        assertThat(result.note()).contains("Line endings also differ").contains("only in whitespace");
    }

    @Test
    void aNewlineInALabelStaysOnTheHeaderLine() {
        TextDiffResult result = TextDiff.compute(
                new TextDiffRequest("a\n+++ forged", "to", text("a\n"), text("b\n"), false, 3, 1024, false),
                Long.MAX_VALUE);

        assertThat(result.diff()).startsWith("--- a +++ forged\n+++ to\n");
    }

    @Test
    void aCapNoHunkFitsUnderLeavesTheDiffEmpty() {
        TextDiffResult result = diff("a\n", "b\n", false, 1);

        assertThat(result.diff()).isEmpty();
        assertThat(result.hunksShown()).isZero();
        assertThat(result.truncated()).isTrue();
    }
}
