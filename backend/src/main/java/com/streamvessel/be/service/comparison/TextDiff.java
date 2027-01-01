package com.streamvessel.be.service.comparison;

import com.github.difflib.algorithm.Change;
import com.github.difflib.algorithm.DiffAlgorithmListener;
import com.github.difflib.algorithm.myers.MyersDiff;
import com.github.difflib.patch.DeltaType;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.function.BiPredicate;
import java.util.function.Function;
import java.util.regex.Pattern;

/**
 * A bounded unified line diff of two texts. The common start and end are trimmed off first, so a
 * small edit in a big file costs almost nothing; what is left runs through Myers' diff, which stops
 * once it passes its edit budget or its deadline.
 */
final class TextDiff {

    /** The most lines a side may have once the common start and end are trimmed off. */
    private static final int MAX_LINES = 20_000;

    /**
     * The most edits Myers' diff may explore. Its memory grows with the square of the edits: at
     * 2,000 a worst case holds under 8 MB, which two at once can afford on a 128 MB heap.
     */
    private static final int MAX_EDITS = 2_000;

    /** A line longer than this is shown cut, around where it first differs from its counterpart. */
    static final int MAX_LINE_CHARS = 1_000;

    /** How much of a long changed line is kept before the point where it first differs. */
    private static final int LEAD_BEFORE_CHANGE = 100;

    private static final Pattern WHITESPACE_RUN = Pattern.compile("\\s+");

    private static final Pattern CONTROL = Pattern.compile("\\p{Cntrl}");

    private static final String NO_NEWLINE = "\\ No newline at end of file\n";

    private TextDiff() {}

    /** One line without its terminator; the last line of a file that does not end in a newline is marked. */
    record Line(String content, boolean lastWithoutNewline) {}

    /** A text's lines, and which line endings it uses. */
    record Lines(List<Line> lines, boolean crlf, boolean lf, boolean endsWithNewline) {

        static Lines of(String text) {
            List<Line> lines = new ArrayList<>();
            boolean crlf = false;
            boolean lf = false;
            int start = 0;
            for (int newline = text.indexOf('\n'); newline >= 0; newline = text.indexOf('\n', start)) {
                boolean carriageReturn = newline > start && text.charAt(newline - 1) == '\r';
                crlf |= carriageReturn;
                lf |= !carriageReturn;
                lines.add(new Line(text.substring(start, carriageReturn ? newline - 1 : newline), false));
                start = newline + 1;
            }
            if (start < text.length()) {
                lines.add(new Line(text.substring(start), true));
            }
            return new Lines(List.copyOf(lines), crlf, lf, start == text.length());
        }

        /** How many lines {@link #of} would split {@code text} into, without splitting it. */
        static int count(String text) {
            int count = 0;
            int start = 0;
            for (int newline = text.indexOf('\n'); newline >= 0; newline = text.indexOf('\n', start)) {
                count++;
                start = newline + 1;
            }
            return start < text.length() ? count + 1 : count;
        }

        int size() {
            return lines.size();
        }

        Line get(int index) {
            return lines.get(index);
        }
    }

    /** Thrown from the diff's progress listener to stop it; never leaves this class. */
    private static final class BudgetSpent extends RuntimeException {
        BudgetSpent(String reason) {
            super(reason, null, false, false);
        }
    }

    /**
     * @param deadlineNanos the {@link System#nanoTime()} past which the diff gives up
     */
    static TextDiffResult compute(TextDiffRequest request, long deadlineNanos) {
        Lines from = Lines.of(request.from().text());
        Lines to = Lines.of(request.to().text());
        BiPredicate<Line, Line> equal = request.ignoreWhitespace() ? equalIgnoringWhitespace() : Line::equals;

        int fromSize = from.size();
        int toSize = to.size();
        int prefix = 0;
        while (prefix < fromSize && prefix < toSize && equal.test(from.get(prefix), to.get(prefix))) {
            prefix++;
        }
        int suffix = 0;
        while (suffix < fromSize - prefix
                && suffix < toSize - prefix
                && equal.test(from.get(fromSize - 1 - suffix), to.get(toSize - 1 - suffix))) {
            suffix++;
        }
        List<Line> fromMiddle = from.lines().subList(prefix, fromSize - suffix);
        List<Line> toMiddle = to.lines().subList(prefix, toSize - suffix);
        if (fromMiddle.size() > MAX_LINES || toMiddle.size() > MAX_LINES) {
            return TextDiffResult.tooDifferent(
                    fromSize,
                    toSize,
                    "More than %,d lines differ on one side, more than this tool compares.".formatted(MAX_LINES));
        }

        List<Change> changes;
        try {
            changes = changes(fromMiddle, toMiddle, equal, deadlineNanos);
        } catch (BudgetSpent spent) {
            return TextDiffResult.tooDifferent(fromSize, toSize, spent.getMessage());
        }
        int offset = prefix;
        // Myers' diff walks its path from the end, so its changes come last first.
        changes = changes.stream()
                .sorted(Comparator.comparingInt(change -> change.startOriginal))
                .map(change -> new Change(
                        change.deltaType,
                        change.startOriginal + offset,
                        change.endOriginal + offset,
                        change.startRevised + offset,
                        change.endRevised + offset))
                .toList();

        int added = 0;
        int removed = 0;
        for (Change change : changes) {
            added += change.endRevised - change.startRevised;
            removed += change.endOriginal - change.startOriginal;
        }
        List<List<Change>> hunks = hunks(changes, request.context());

        String diff = null;
        int hunksShown = 0;
        boolean truncated = false;
        if (!request.summaryOnly()) {
            StringBuilder text = new StringBuilder();
            if (!hunks.isEmpty()) {
                text.append("--- ").append(oneLine(request.fromLabel())).append('\n');
                text.append("+++ ").append(oneLine(request.toLabel())).append('\n');
            }
            int bytes = utf8Length(text);
            for (List<Change> hunk : hunks) {
                String rendered = render(hunk, from, to, request.context());
                int hunkBytes = utf8Length(rendered);
                if (bytes + hunkBytes > request.maxDiffBytes()) {
                    truncated = true;
                    break;
                }
                text.append(rendered);
                bytes += hunkBytes;
                hunksShown++;
            }
            // A header with no hunk under it says nothing.
            diff = hunksShown == 0 ? "" : text.toString();
        }

        List<TextDifference> kinds = differencesBesideLines(request, from, to);
        boolean sameLines = sameContents(from, to);
        List<TextDifference> onlyDiffersIn = sameLines && !kinds.isEmpty() ? kinds : null;
        List<String> notes = new ArrayList<>();
        if (!sameLines && kinds.contains(TextDifference.LINE_ENDINGS)) {
            notes.add("Line endings also differ (CRLF on one side, LF on the other); the diff does not show them.");
        }
        if (!sameLines && changes.isEmpty()) {
            notes.add("The files differ only in whitespace, which ignoreWhitespace leaves out.");
        }
        if (sameLines && kinds.isEmpty()) {
            // Only differing bytes reach a diff, so something the lines cannot show differs.
            notes.add("The bytes differ in ways a line diff does not show: line endings mixed within a file,"
                    + " or bytes that are not valid UTF-8.");
        }
        String note = notes.isEmpty() ? null : String.join(" ", notes);
        return new TextDiffResult(
                false,
                fromSize,
                toSize,
                added,
                removed,
                hunks.size(),
                hunksShown,
                onlyDiffersIn,
                diff,
                truncated,
                note);
    }

    private static List<Change> changes(
            List<Line> from, List<Line> to, BiPredicate<Line, Line> equal, long deadlineNanos) {
        if (from.isEmpty() && to.isEmpty()) {
            return List.of();
        }
        if (from.isEmpty()) {
            return List.of(new Change(DeltaType.INSERT, 0, 0, 0, to.size()));
        }
        if (to.isEmpty()) {
            return List.of(new Change(DeltaType.DELETE, 0, from.size(), 0, 0));
        }
        return new MyersDiff<Line>(equal).computeDiff(from, to, new DiffAlgorithmListener() {
            @Override
            public void diffStart() {}

            @Override
            public void diffStep(int edits, int max) {
                if (edits > MAX_EDITS) {
                    throw new BudgetSpent("The files differ in more than %,d places, more than this tool compares."
                            .formatted(MAX_EDITS));
                }
                if (System.nanoTime() - deadlineNanos > 0
                        || Thread.currentThread().isInterrupted()) {
                    throw new BudgetSpent("The diff took longer than this tool allows.");
                }
            }

            @Override
            public void diffEnd() {}
        });
    }

    /** Changes closer than twice the context share one hunk, as unified diffs join them. */
    private static List<List<Change>> hunks(List<Change> changes, int context) {
        List<List<Change>> hunks = new ArrayList<>();
        List<Change> current = null;
        for (Change change : changes) {
            if (current != null && change.startOriginal - current.getLast().endOriginal <= 2 * context) {
                current.add(change);
            } else {
                current = new ArrayList<>();
                current.add(change);
                hunks.add(current);
            }
        }
        return hunks;
    }

    private static String render(List<Change> hunk, Lines from, Lines to, int context) {
        Change first = hunk.getFirst();
        Change last = hunk.getLast();
        int fromStart = Math.max(0, first.startOriginal - context);
        int fromEnd = Math.min(from.size(), last.endOriginal + context);
        int toStart = first.startRevised - (first.startOriginal - fromStart);
        int toEnd = last.endRevised + (fromEnd - last.endOriginal);

        StringBuilder text = new StringBuilder("@@ -")
                .append(range(fromStart, fromEnd - fromStart))
                .append(" +")
                .append(range(toStart, toEnd - toStart))
                .append(" @@\n");
        int fromAt = fromStart;
        int toAt = toStart;
        for (Change change : hunk) {
            while (fromAt < change.startOriginal) {
                line(text, ' ', to.get(toAt), null);
                fromAt++;
                toAt++;
            }
            int removed = change.endOriginal - change.startOriginal;
            int added = change.endRevised - change.startRevised;
            for (int index = 0; index < removed; index++) {
                Line counterpart = index < added ? to.get(change.startRevised + index) : null;
                line(text, '-', from.get(change.startOriginal + index), counterpart);
            }
            for (int index = 0; index < added; index++) {
                Line counterpart = index < removed ? from.get(change.startOriginal + index) : null;
                line(text, '+', to.get(change.startRevised + index), counterpart);
            }
            fromAt = change.endOriginal;
            toAt = change.endRevised;
        }
        while (fromAt < fromEnd) {
            line(text, ' ', to.get(toAt), null);
            fromAt++;
            toAt++;
        }
        return text.toString();
    }

    /** A unified diff's range: one line is just its number, none is the line before it and 0. */
    private static String range(int start, int count) {
        if (count == 1) {
            return Integer.toString(start + 1);
        }
        return (count == 0 ? start : start + 1) + "," + count;
    }

    private static void line(StringBuilder text, char marker, Line line, Line counterpart) {
        text.append(marker)
                .append(shown(line.content(), counterpart == null ? null : counterpart.content()))
                .append('\n');
        if (line.lastWithoutNewline()) {
            text.append(NO_NEWLINE);
        }
    }

    /**
     * A long line cut to {@link #MAX_LINE_CHARS}. A changed line is cut around where it first
     * differs from the line it replaced, so a minified one-line file still shows its change.
     */
    static String shown(String content, String counterpart) {
        if (content.length() <= MAX_LINE_CHARS) {
            return content;
        }
        int start = counterpart == null ? 0 : Math.max(0, commonPrefix(content, counterpart) - LEAD_BEFORE_CHANGE);
        start = Math.min(start, content.length() - MAX_LINE_CHARS);
        if (start > 0 && Character.isLowSurrogate(content.charAt(start))) {
            start--;
        }
        int end = start + MAX_LINE_CHARS;
        if (end < content.length() && Character.isLowSurrogate(content.charAt(end))) {
            end--;
        }
        StringBuilder cut = new StringBuilder();
        if (start > 0) {
            cut.append("…[").append(start).append(" characters]");
        }
        cut.append(content, start, end);
        if (end < content.length()) {
            cut.append("…[").append(content.length() - end).append(" more characters]");
        }
        return cut.toString();
    }

    private static int commonPrefix(String one, String other) {
        int limit = Math.min(one.length(), other.length());
        int index = 0;
        while (index < limit && one.charAt(index) == other.charAt(index)) {
            index++;
        }
        return index;
    }

    /**
     * Lines equal once stripped and with each whitespace run made one space. Each line is squeezed
     * once, not on every one of the diff's comparisons.
     */
    private static BiPredicate<Line, Line> equalIgnoringWhitespace() {
        Map<Line, String> squeezed = new HashMap<>();
        Function<Line, String> squeeze =
                line -> WHITESPACE_RUN.matcher(line.content().strip()).replaceAll(" ");
        return (one, other) -> one.lastWithoutNewline() == other.lastWithoutNewline()
                && squeezed.computeIfAbsent(one, squeeze).equals(squeezed.computeIfAbsent(other, squeeze));
    }

    /** What differs between the texts that the lines themselves do not carry. */
    private static List<TextDifference> differencesBesideLines(TextDiffRequest request, Lines from, Lines to) {
        List<TextDifference> kinds = new ArrayList<>();
        boolean bothEndLines = (from.crlf() || from.lf()) && (to.crlf() || to.lf());
        if (bothEndLines && (from.crlf() != to.crlf() || from.lf() != to.lf())) {
            kinds.add(TextDifference.LINE_ENDINGS);
        }
        if (from.endsWithNewline() != to.endsWithNewline()) {
            kinds.add(TextDifference.TRAILING_NEWLINE);
        }
        if (request.from().bom() != request.to().bom()) {
            kinds.add(TextDifference.BOM);
        }
        return kinds;
    }

    private static boolean sameContents(Lines from, Lines to) {
        if (from.size() != to.size()) {
            return false;
        }
        for (int index = 0; index < from.size(); index++) {
            if (!from.get(index).content().equals(to.get(index).content())) {
                return false;
            }
        }
        return true;
    }

    /** A key or connection name with its control characters shown as spaces, so it stays one line. */
    private static String oneLine(String label) {
        return CONTROL.matcher(label).replaceAll(" ");
    }

    private static int utf8Length(CharSequence text) {
        return text.toString().getBytes(StandardCharsets.UTF_8).length;
    }
}
