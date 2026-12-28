package com.streamvessel.be.util;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import java.time.Instant;
import org.junit.jupiter.api.Test;

class OncePerWindowTest {

    private static final Instant T0 = Instant.parse("2026-08-29T10:00:00Z");

    private final OncePerWindow window = new OncePerWindow(Duration.ofHours(1));

    @Test
    void allowsTheFirstClaim() {
        assertThat(window.claim(T0)).isNotNull();
    }

    @Test
    void refusesASecondClaimInsideTheWindow() {
        window.commit(window.claim(T0), T0);

        assertThat(window.claim(T0.plusSeconds(3599))).isNull();
    }

    @Test
    void allowsAgainOnceTheWindowHasPassed() {
        window.commit(window.claim(T0), T0);

        assertThat(window.claim(T0.plusSeconds(3601))).isNotNull();
    }

    @Test
    void anUncommittedClaimDoesNotSpendTheWindow() {
        assertThat(window.claim(T0)).isNotNull();

        // The point of the split: a send that threw must not silence the next attempt.
        assertThat(window.claim(T0)).isNotNull();
    }
}
