package com.streamvessel.be.assistant.consent;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import org.junit.jupiter.api.Test;

class ConsentBudgetTest {

    private Instant now = Instant.parse("2026-12-15T10:00:00Z");

    private final ConsentBudget budget = new ConsentBudget(new Clock() {
        @Override
        public ZoneOffset getZone() {
            return ZoneOffset.UTC;
        }

        @Override
        public Clock withZone(java.time.ZoneId zone) {
            return this;
        }

        @Override
        public Instant instant() {
            return now;
        }
    });

    @Test
    void fiveThousandAnHourThenItAsksUntilTheHourPasses() {
        assertThat(budget.trySpend(42L, 4000)).isTrue();
        assertThat(budget.trySpend(42L, 1000)).isTrue();
        assertThat(budget.trySpend(42L, 1)).isFalse();
        assertThat(budget.trySpend(7L, 1)).isTrue();

        now = now.plus(Duration.ofMinutes(61));

        assertThat(budget.trySpend(42L, 1)).isTrue();
    }
}
