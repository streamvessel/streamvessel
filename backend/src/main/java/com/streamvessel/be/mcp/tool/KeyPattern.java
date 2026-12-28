package com.streamvessel.be.mcp.tool;

import com.streamvessel.be.mcp.McpToolException;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.regex.PatternSyntaxException;

/**
 * The key filter {@code find_objects} was given: exactly one of a glob or a regular expression,
 * compiled once and asked about every key the scan returns.
 *
 * A glob is anchored and describes the whole key, which is what {@code *.csv} means to the person
 * who typed it. A regex searches, as {@code grep} does, so {@code \.csv$} and {@code ^data/} both
 * work without spelling out the rest of the key.
 *
 * Both ceilings here exist because the caller supplies the pattern; see the design note for the
 * measurements behind each.
 */
final class KeyPattern {

    /** Compilation is superlinear in the pattern's length, and runs before a single key is read. */
    static final int MAX_LENGTH = 1024;

    /** Characters the matcher may read across one whole search, spent over every key it sees. */
    private static final long CHARACTER_BUDGET = 50_000_000L;

    private final Pattern pattern;
    private final boolean anchored;
    private long remaining;

    private KeyPattern(Pattern pattern, boolean anchored, long characterBudget) {
        this.pattern = pattern;
        this.anchored = anchored;
        this.remaining = characterBudget;
    }

    /** Refuses both and neither: a call naming two filters has no obvious winner to pick. */
    static KeyPattern of(String glob, String regex) {
        return of(glob, regex, CHARACTER_BUDGET);
    }

    /** The budget is a parameter so a test can exhaust it without spending the real one. */
    static KeyPattern of(String glob, String regex, long characterBudget) {
        boolean hasGlob = glob != null && !glob.isEmpty();
        boolean hasRegex = regex != null && !regex.isEmpty();
        if (hasGlob == hasRegex) {
            throw new McpToolException("Pass exactly one of glob or regex.");
        }
        String source = hasGlob ? glob : regex;
        if (source.length() > MAX_LENGTH) {
            throw new McpToolException(("That pattern is %d characters and the limit is %d. Match on a short pattern "
                            + "and narrow the search with prefix instead.")
                    .formatted(source.length(), MAX_LENGTH));
        }
        return hasGlob
                ? new KeyPattern(globToPattern(source), true, characterBudget)
                : new KeyPattern(compile(source), false, characterBudget);
    }

    boolean matches(String key) {
        Matcher matcher = pattern.matcher(new BoundedKey(key));
        try {
            return anchored ? matcher.matches() : matcher.find();
        } catch (PatternTooSlowException e) {
            throw new McpToolException("That pattern takes too long to run against these keys. Simplify it, or use "
                    + "glob, where '*' matches any characters and '?' matches one.");
        }
    }

    private static Pattern compile(String regex) {
        try {
            return Pattern.compile(regex);
        } catch (PatternSyntaxException e) {
            // The position the JDK names is the one thing that lets a model fix the pattern.
            throw new McpToolException("That regex is not valid: " + e.getMessage());
        }
    }

    /**
     * Only {@code *} and {@code ?} are special, and {@code *} crosses folder separators. Every
     * other character is literal, including the ones a regex would claim: an S3 key legitimately
     * contains {@code .}, {@code +} and {@code (}.
     */
    private static Pattern globToPattern(String glob) {
        StringBuilder regex = new StringBuilder();
        StringBuilder literal = new StringBuilder();
        for (int i = 0; i < glob.length(); i++) {
            char c = glob.charAt(i);
            if (c == '*' || c == '?') {
                appendLiteral(literal, regex);
                regex.append(c == '*' ? ".*" : ".");
            } else {
                literal.append(c);
            }
        }
        appendLiteral(literal, regex);
        // DOTALL, or a key containing a newline would be invisible to a pattern ending in '*'.
        return Pattern.compile(regex.toString(), Pattern.DOTALL);
    }

    private static void appendLiteral(StringBuilder literal, StringBuilder regex) {
        if (!literal.isEmpty()) {
            regex.append(Pattern.quote(literal.toString()));
            literal.setLength(0);
        }
    }

    private void spend(int characters) {
        remaining -= characters;
        if (remaining < 0) {
            throw new PatternTooSlowException();
        }
    }

    /** Thrown through the matcher, which has no other way to be interrupted. */
    private static final class PatternTooSlowException extends RuntimeException {

        private PatternTooSlowException() {
            super(null, null, false, false);
        }
    }

    /**
     * The key, metered. Every way the matcher can read it is charged to the shared budget, so
     * backtracking that would otherwise run for hours ends in milliseconds instead.
     */
    private final class BoundedKey implements CharSequence {

        private final String key;

        private BoundedKey(String key) {
            this.key = key;
        }

        @Override
        public int length() {
            return key.length();
        }

        @Override
        public char charAt(int index) {
            spend(1);
            return key.charAt(index);
        }

        /**
         * Charged, not free: under CANON_EQ the engine reads through {@code toString} instead of
         * character by character, and a pattern turns that on for itself with the undocumented
         * inline {@code (?c)} flag. An unmetered whole-sequence read is a way round the budget.
         */
        @Override
        public CharSequence subSequence(int start, int end) {
            spend(end - start);
            return key.subSequence(start, end);
        }

        @Override
        public String toString() {
            spend(key.length());
            return key;
        }
    }
}
