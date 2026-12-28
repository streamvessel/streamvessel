package com.streamvessel.be.webhook.check;

/**
 * An automation's file pattern, such as {@code *.pdf}, matched against a file's name (not its
 * folder). {@code *} matches any run of characters, {@code ?} matches one, and everything else is
 * literal.
 *
 * Matching walks both strings once and, on a mismatch, backs up only to the last {@code *}, so no
 * pattern can make a check slow (a regular expression could backtrack for a very long time).
 */
public final class FileNamePattern {

    private FileNamePattern() {}

    public static boolean matches(String pattern, String name) {
        int p = 0; // position in pattern
        int n = 0; // position in name
        int lastStar = -1;
        int starMatchEnd = 0; // where in name that '*' currently stops matching

        while (n < name.length()) {
            boolean inPattern = p < pattern.length();
            char next = inPattern ? pattern.charAt(p) : 0;
            if (inPattern && next == '*') {
                // Let the '*' match nothing for now; widen it later if the rest doesn't fit.
                lastStar = p++;
                starMatchEnd = n;
            } else if (inPattern && (next == '?' || next == name.charAt(n))) {
                p++;
                n++;
            } else if (lastStar >= 0) {
                // Mismatch: let the last '*' swallow one more character and retry after it.
                p = lastStar + 1;
                n = ++starMatchEnd;
            } else {
                return false;
            }
        }
        // The name is used up; only trailing '*'s may be left in the pattern.
        while (p < pattern.length() && pattern.charAt(p) == '*') {
            p++;
        }
        return p == pattern.length();
    }
}
