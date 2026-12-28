package com.streamvessel.be.ingest;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import org.junit.jupiter.api.Test;

class TokenAttemptLimiterTest {

    private final IngestProperties properties = new IngestProperties(true, 120, 8, 6, 50, 3, 5, Duration.ofMinutes(5));
    private final TokenAttemptLimiter limiter =
            new TokenAttemptLimiter(properties, Clock.fixed(Instant.parse("2026-10-20T12:00:00Z"), ZoneOffset.UTC));

    /** The client id is public: failures from one address must never lock out the agent's others. */
    @Test
    void failuresFromOneAddressNeverLockTheClientIdOutElsewhere() {
        for (int i = 0; i < 3; i++) {
            limiter.recordFailure("sva_public", "203.0.113.9");
        }

        assertThat(limiter.retryAfter("sva_public", "203.0.113.9")).isPositive();
        assertThat(limiter.retryAfter("sva_public", "198.51.100.7")).isZero();
    }

    @Test
    void successesAreLimitedPerClientIdOnTheirOwnBudget() {
        for (int i = 0; i < 5; i++) {
            assertThat(limiter.retryAfter("sva_busy", "198.51.100." + i)).isZero();
            limiter.recordSuccess("sva_busy");
        }

        assertThat(limiter.retryAfter("sva_busy", "198.51.100.200")).isPositive();
        assertThat(limiter.retryAfter("sva_other", "198.51.100.200")).isZero();
    }
}
