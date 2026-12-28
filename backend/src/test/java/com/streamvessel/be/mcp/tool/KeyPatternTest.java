package com.streamvessel.be.mcp.tool;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.streamvessel.be.mcp.McpToolException;
import org.junit.jupiter.api.Test;

/** What find_objects will and will not match, and what stops a pattern running away. */
class KeyPatternTest {

    /** U+0301. A run of combining marks is what makes NFC normalisation expensive. */
    private static final String COMBINING_ACUTE = String.valueOf((char) 0x0301);

    private static KeyPattern glob(String glob) {
        return KeyPattern.of(glob, null);
    }

    private static KeyPattern regex(String regex) {
        return KeyPattern.of(null, regex);
    }

    /** The request the tool exists for: every CSV under a prefix, however deeply nested. */
    @Test
    void aGlobStarCrossesFolderSeparators() {
        KeyPattern pattern = glob("*.csv");

        assertThat(pattern.matches("data/2024/q1.csv")).isTrue();
        assertThat(pattern.matches("q1.csv")).isTrue();
        assertThat(pattern.matches("data/2024/q1.csv.gz")).isFalse();
    }

    /** Anchored: a glob describes the whole key, so a bare word is not a substring search. */
    @Test
    void aGlobDescribesTheWholeKey() {
        assertThat(glob("report").matches("data/report.csv")).isFalse();
        assertThat(glob("*report*").matches("data/report.csv")).isTrue();
        assertThat(glob("data/*").matches("data/report.csv")).isTrue();
    }

    @Test
    void aGlobQuestionMarkMatchesExactlyOneCharacter() {
        assertThat(glob("q?.csv").matches("q1.csv")).isTrue();
        assertThat(glob("q?.csv").matches("q12.csv")).isFalse();
    }

    /**
     * A key legitimately contains {@code .}, {@code +} and {@code (}. A glob that quietly behaved
     * as a regex would match the wrong objects rather than fail, which on a listing feeding a
     * delete is the worse of the two.
     */
    @Test
    void everyCharacterOtherThanStarAndQuestionMarkIsLiteralInAGlob() {
        assertThat(glob("a.txt").matches("axtxt")).isFalse();
        assertThat(glob("a.txt").matches("a.txt")).isTrue();
        assertThat(glob("v1+2(final).txt").matches("v1+2(final).txt")).isTrue();
    }

    /** grep semantics, because that is what someone writing a regex expects of one. */
    @Test
    void aRegexIsSearchedAnywhereInTheKey() {
        assertThat(regex("\\.csv$").matches("data/2024/q1.csv")).isTrue();
        assertThat(regex("^data/").matches("data/2024/q1.csv")).isTrue();
        assertThat(regex("^data/[0-9]{4}/").matches("data/2024/q1.csv")).isTrue();
        assertThat(regex("^data/[0-9]{4}/").matches("data/archive/q1.csv")).isFalse();
    }

    @Test
    void matchingIsCaseSensitiveBecauseKeysAre() {
        assertThat(glob("*.csv").matches("Q1.CSV")).isFalse();
        assertThat(regex("csv").matches("Q1.CSV")).isFalse();
    }

    @Test
    void namingNeitherPatternOrBothIsRefused() {
        assertThatThrownBy(() -> KeyPattern.of(null, null))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("exactly one");
        assertThatThrownBy(() -> KeyPattern.of("*.csv", "\\.csv$"))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("exactly one");
    }

    /** An empty string is an argument the caller did not really pass. */
    @Test
    void anEmptyPatternCountsAsAbsent() {
        assertThat(KeyPattern.of("", "\\.csv$").matches("q1.csv")).isTrue();
        assertThatThrownBy(() -> KeyPattern.of("", "")).isInstanceOf(McpToolException.class);
    }

    /** The syntax error names the position, which is what lets a model fix it rather than guess. */
    @Test
    void anInvalidRegexIsRefusedWithTheReason() {
        assertThatThrownBy(() -> regex("(unclosed"))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("not valid");
    }

    /**
     * Ten characters, exponential time. Without the meter this call runs until the request times
     * out and keeps burning a thread long afterwards, since java.util.regex has no timeout and
     * honours no interrupt. The budget is small here only so the test is fast.
     *
     * Not the textbook {@code (a+)+$}: Java 25 absorbs that one in a few hundred reads, so a test
     * written against it would pass with the meter removed.
     */
    @Test
    void aCatastrophicallyBacktrackingRegexIsAbandonedRatherThanRun() {
        KeyPattern pattern = KeyPattern.of(null, "((a+)+)+$", 100_000L);

        assertThatThrownBy(() -> pattern.matches("a".repeat(40) + "b"))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("too long to run");
    }

    /**
     * Compilation runs before a key is read and is superlinear in the pattern's length, so it is
     * the one cost the character budget cannot reach. A 160 KB glob of one repeated character
     * costs tens of CPU-seconds and makes no storage call at all.
     */
    @Test
    void aPatternTooLongToCompileCheaplyIsRefusedBeforeItIsCompiled() {
        String huge = "a".repeat(KeyPattern.MAX_LENGTH + 1);

        assertThatThrownBy(() -> glob(huge))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("the limit is " + KeyPattern.MAX_LENGTH);
        assertThatThrownBy(() -> regex(huge))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("the limit is " + KeyPattern.MAX_LENGTH);
    }

    /**
     * Metering only {@code charAt} leaves a way round the budget. Under CANON_EQ the engine reads
     * the whole sequence through {@code toString} instead, and a pattern turns CANON_EQ on for
     * itself with the undocumented inline {@code (?c)} flag — so the same budget buys orders of
     * magnitude more work.
     *
     * The key below costs about 4,000 metered characters when only {@code charAt} is charged and
     * about 121,000 when the whole-sequence reads are, which is what makes the budget here
     * discriminating: charge only {@code charAt} and this call completes.
     */
    @Test
    void aPatternReadingTheWholeKeyAtOnceIsChargedForIt() {
        KeyPattern pattern = KeyPattern.of(null, "(?c)(?s)[^&]*zzz", 10_000L);
        String combining = "a" + COMBINING_ACUTE.repeat(60) + "b";

        assertThatThrownBy(() -> pattern.matches(combining))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("too long to run");
    }

    /**
     * The budget covers the whole search, not one match. A scan runs the pattern once per key, so
     * a per-key meter would bound each match and none of the work.
     */
    @Test
    void theBudgetIsSpentAcrossEveryKeyOfOneSearch() {
        KeyPattern pattern = KeyPattern.of("*b", null, 50L);

        assertThat(pattern.matches("ab"))
                .as("one short key is well inside the budget")
                .isTrue();

        assertThatThrownBy(() -> {
                    for (int key = 0; key < 200; key++) {
                        pattern.matches("ab");
                    }
                })
                .as("a budget that reset per key would bound each match and none of the work")
                .isInstanceOf(McpToolException.class);
    }
}
