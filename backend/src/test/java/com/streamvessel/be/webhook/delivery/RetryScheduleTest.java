package com.streamvessel.be.webhook.delivery;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import java.time.Instant;
import java.util.random.RandomGenerator;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

class RetryScheduleTest {

    private static final Instant NOW = Instant.parse("2026-11-08T12:00:00Z");

    /** Always draws {@code value}, so the jitter is pinned. */
    private static RandomGenerator drawing(double value) {
        return new RandomGenerator() {
            @Override
            public long nextLong() {
                return 0;
            }

            @Override
            public double nextDouble() {
                return value;
            }
        };
    }

    @ParameterizedTest
    @CsvSource({"1, PT1M", "2, PT5M", "3, PT30M", "4, PT2H", "5, PT6H"})
    void waitsTheScheduledTimePlusUpToAFifthMore(int attemptsMade, Duration wait) {
        assertThat(RetrySchedule.next(attemptsMade, NOW, drawing(0))).contains(NOW.plus(wait));
        assertThat(RetrySchedule.next(attemptsMade, NOW, drawing(Math.nextDown(1.0)))
                        .orElseThrow())
                .isAfter(NOW.plus(wait))
                .isBefore(NOW.plus(wait).plus(wait.dividedBy(5)));
    }

    @Test
    void noRetryAfterTheSixthAttemptOrBeforeTheFirst() {
        assertThat(RetrySchedule.next(RetrySchedule.MAX_ATTEMPTS, NOW, drawing(0)))
                .isEmpty();
        assertThat(RetrySchedule.next(0, NOW, drawing(0))).isEmpty();
        assertThat(RetrySchedule.MAX_ATTEMPTS).isEqualTo(6);
    }
}
