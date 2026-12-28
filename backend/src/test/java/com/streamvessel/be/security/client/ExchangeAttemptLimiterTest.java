package com.streamvessel.be.security.client;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.util.MutableClock;
import java.time.Duration;
import java.time.Instant;
import org.junit.jupiter.api.Test;

/**
 * A cost bound rather than an access control, which is what makes its unusual choices right: it
 * fails open when saturated, and it forgets everything on restart. Both are only defensible if the
 * boundaries behave, and nothing else in the suite exercises them.
 */
class ExchangeAttemptLimiterTest {

    private static final Instant START = Instant.parse("2026-09-02T12:00:00Z");
    private static final String CALLER = "203.0.113.7";

    private final MutableClock clock = new MutableClock(START);
    private final ExchangeAttemptLimiter limiter = new ExchangeAttemptLimiter(clock);

    /** Fills the map to its cap with distinct callers, which is the state the fail-open path needs. */
    private void saturateWithDistinctCallers() {
        for (int i = 0; i < 10_000; i++) {
            limiter.allow("10." + (i / 65536) + "." + (i / 256 % 256) + "." + (i % 256));
        }
    }

    private int allowedOutOf(String caller, int attempts) {
        int allowed = 0;
        for (int i = 0; i < attempts; i++) {
            if (limiter.allow(caller)) {
                allowed++;
            }
        }
        return allowed;
    }

    private int allowedOutOf(int attempts) {
        int allowed = 0;
        for (int i = 0; i < attempts; i++) {
            if (limiter.allow(CALLER)) {
                allowed++;
            }
        }
        return allowed;
    }

    @Test
    void aCallerIsAllowedUpToTheCeilingAndRefusedAfterIt() {
        assertThat(allowedOutOf(100))
                .as("the ceiling is what is under test, so this must be neither 0 nor all of them")
                .isEqualTo(60);
    }

    @Test
    void oneRealSignInIsNowhereNearTheCeiling() {
        // A client exchanges once per sign-in. If this ever fails the limit has been set below
        // honest usage, which is the failure mode that matters to users.
        assertThat(limiter.allow(CALLER)).isTrue();
    }

    @Test
    void theBudgetIsRestoredOnceTheWindowPasses() {
        assertThat(allowedOutOf(60)).isEqualTo(60);
        assertThat(limiter.allow(CALLER)).isFalse();

        clock.advance(Duration.ofMinutes(1).plusSeconds(1));

        assertThat(limiter.allow(CALLER))
                .as("a spent window must not bar the caller forever")
                .isTrue();
    }

    @Test
    void aCallerOverTheCeilingDoesNotSpendAnotherCallersBudget() {
        allowedOutOf(100);

        assertThat(limiter.allow("198.51.100.4")).isTrue();
    }

    /**
     * The window is per caller and starts when they first appear, so it does not slide forward with
     * every attempt — an attempt made just before it closes must not extend it.
     */
    @Test
    void theWindowDoesNotSlideForwardWithEachAttempt() {
        assertThat(limiter.allow(CALLER)).isTrue();
        clock.advance(Duration.ofSeconds(59));
        assertThat(allowedOutOf(59)).isEqualTo(59);

        clock.advance(Duration.ofSeconds(2));

        assertThat(limiter.allow(CALLER))
                .as("the window opened at the first attempt, so it has closed by now")
                .isTrue();
    }

    /**
     * The map's keys come from callers, so it is an attack surface of its own. Past the cap a new
     * caller is allowed through without being recorded — denying everyone at that point would turn
     * a flood from many addresses into exactly the outage the limiter exists to prevent.
     */
    @Test
    void aFloodFromManyAddressesFailsOpenRatherThanLockingEveryoneOut() {
        saturateWithDistinctCallers();

        assertThat(limiter.allow("198.51.100.9"))
                .as("a caller arriving once the map is full must still be served")
                .isTrue();
    }

    /**
     * The cap is a memory bound, and nothing else here would notice its loss: an unbounded map also
     * serves a new caller and still counts a tracked one. What only the cap explains is that a
     * caller arriving past it is never recorded, and so is never counted either.
     */
    @Test
    void aCallerArrivingPastTheCapIsNotRecordedAtAll() {
        saturateWithDistinctCallers();

        assertThat(allowedOutOf("198.51.100.9", 100))
                .as("recording this caller would both count it and grow the map past its bound")
                .isEqualTo(100);
    }

    /**
     * The counterpart: the fail-open path must not be a way to buy unlimited attempts, so a caller
     * already being tracked keeps being counted even while the map is saturated.
     */
    @Test
    void aTrackedCallerIsStillCountedWhileTheMapIsSaturated() {
        allowedOutOf(60);
        saturateWithDistinctCallers();

        assertThat(limiter.allow(CALLER)).isFalse();
    }

    @Test
    void expiredWindowsAreSweptSoTheMapDoesNotStaySaturatedForever() {
        saturateWithDistinctCallers();
        clock.advance(Duration.ofMinutes(2));

        // The sweep runs on the next call, after which a fresh caller is tracked and counted again.
        assertThat(limiter.allow(CALLER)).isTrue();
        assertThat(allowedOutOf(100)).isEqualTo(59);
    }
}
