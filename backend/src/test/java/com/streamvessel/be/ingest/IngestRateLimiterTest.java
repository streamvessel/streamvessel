package com.streamvessel.be.ingest;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;

class IngestRateLimiterTest {

    private static final Instant START = Instant.parse("2026-10-20T12:00:00Z");

    private Instant now = START;
    private final Clock clock = new Clock() {
        @Override
        public ZoneId getZone() {
            return ZoneOffset.UTC;
        }

        @Override
        public Clock withZone(ZoneId zone) {
            return this;
        }

        @Override
        public Instant instant() {
            return now;
        }
    };
    private final IngestRateLimiter limiter = new IngestRateLimiter(clock);
    private final UUID agent = UUID.randomUUID();
    private final IngestLimits limits = new IngestLimits(2, 8);

    /** Checking counts nothing; only the charge after a successful presign does. */
    @Test
    void uploadsPerMinuteAreCheckedThenChargedAndRecoverInTheNextWindow() {
        assertThat(limiter.uploadWait(agent, "web-1", limits)).isZero();
        assertThat(limiter.uploadWait(agent, "web-1", limits)).isZero();
        limiter.chargeUploads(agent, "web-1", 2);

        assertThat(limiter.uploadWait(agent, "web-1", limits)).isBetween(1L, 61L);
        assertThat(limiter.uploadsAvailable(agent, "web-1", limits)).isZero();
        now = START.plus(Duration.ofSeconds(61));
        assertThat(limiter.uploadWait(agent, "web-1", limits)).isZero();
        assertThat(limiter.uploadsAvailable(agent, "web-1", limits)).isEqualTo(2);
    }

    /** A DaemonSet shares one agent; each node gets its own budget rather than a slice of one. */
    @Test
    void budgetsArePerInstanceSoAFleetDoesNotShareOne() {
        limiter.chargeUploads(agent, "node-1", 2);
        assertThat(limiter.uploadWait(agent, "node-1", limits)).isPositive();
        assertThat(limiter.uploadsAvailable(agent, "node-2", limits)).isEqualTo(2);

        for (int i = 0; i < 6; i++) {
            assertThat(limiter.acquireLeaseCall(agent, "node-" + i, 1)).isZero();
        }
        assertThat(limiter.acquireLeaseCall(agent, "node-0", 1)).isPositive();
    }

    @Test
    void slotsAreToppedUpToTheCapAsOldOnesExpire() {
        assertThat(limiter.slotsAvailable(agent, "web-1", 8)).isEqualTo(8);
        limiter.recordSlots(agent, "web-1", List.of(START.plusSeconds(60), START.plusSeconds(3600)));

        assertThat(limiter.slotsAvailable(agent, "web-1", 8)).isEqualTo(6);
        assertThat(limiter.slotsAvailable(agent, "web-2", 8)).isEqualTo(8);
        now = START.plusSeconds(61);
        assertThat(limiter.slotsAvailable(agent, "web-1", 8)).isEqualTo(7);
    }

    @Test
    void anAgentsOwnLimitsOnlyEverLowerTheDeploymentCeilings() {
        IngestProperties ceilings = new IngestProperties(true, 120, 8, 6, 50, 10, 600, Duration.ofMinutes(5));

        assertThat(IngestLimits.effective(new IngestLimits(1_000, 5), ceilings)).isEqualTo(new IngestLimits(120, 5));
        assertThat(IngestLimits.effective(null, ceilings)).isEqualTo(new IngestLimits(120, 8));
    }
}
