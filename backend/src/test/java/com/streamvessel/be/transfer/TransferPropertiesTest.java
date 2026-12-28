package com.streamvessel.be.transfer;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.Duration;
import org.junit.jupiter.api.Test;

/**
 * {@code apiCallAttemptTimeout}/{@code apiCallTimeout} must move with {@code heartbeatTimeout},
 * not sit as independent numbers that can drift apart from it.
 */
class TransferPropertiesTest {

    @Test
    void apiCallTimeouts_derivesFromTheDefaultHeartbeatTimeout() {
        TransferProperties properties = new TransferProperties();

        assertThat(properties.apiCallAttemptTimeout()).isEqualTo(Duration.ofSeconds(75));
        assertThat(properties.apiCallTimeout()).isEqualTo(Duration.ofSeconds(150));
    }

    @Test
    void aJobMayAlwaysStartAtLeastOnce() {
        TransferProperties properties = new TransferProperties();
        properties.setMaxAttempts(0);

        assertThatThrownBy(properties::validate).hasMessageContaining("max-attempts");
    }

    @Test
    void apiCallTimeouts_scaleWithAConfiguredHeartbeatTimeout() {
        TransferProperties properties = new TransferProperties();
        properties.setHeartbeatTimeout(Duration.ofMinutes(8));

        assertThat(properties.apiCallAttemptTimeout()).isEqualTo(Duration.ofMinutes(2));
        assertThat(properties.apiCallTimeout()).isEqualTo(Duration.ofMinutes(4));
    }

    /**
     * The real safety property is not "apiCallTimeout leaves a quarter of heartbeatTimeout
     * unused" in isolation — a call beginning right as the heartbeat gate becomes due already
     * spends that quarter before the call itself even starts. What has to fit is one gate
     * interval of pre-existing staleness plus the call's own worst case, with real slack left
     * over below heartbeatTimeout, not merely a non-negative remainder.
     */
    @Test
    void oneGateIntervalPlusApiCallTimeoutLeavesRealSlackBelowTheHeartbeatTimeout() {
        TransferProperties properties = new TransferProperties();
        properties.setHeartbeatTimeout(Duration.ofSeconds(300));

        Duration gateInterval = properties.getHeartbeatTimeout().dividedBy(TransferProperties.HEARTBEAT_FRACTION);
        Duration worstCaseStaleness = gateInterval.plus(properties.apiCallTimeout());
        Duration slack = properties.getHeartbeatTimeout().minus(worstCaseStaleness);

        assertThat(worstCaseStaleness).isLessThan(properties.getHeartbeatTimeout());
        // Not just "some" slack: a full gate interval survives even in the worst case, which is
        // what makes it safe to rely on rather than a coincidence of these particular numbers.
        assertThat(slack).isEqualTo(gateInterval);
    }

    /**
     * An attempt-timeout failure is retried by the SDK; a retry cut to less than half the overall
     * budget is close to useless, since it only ever has time to repeat the exact kind of stall
     * the first attempt just hit.
     */
    @Test
    void apiCallAttemptTimeout_isAtMostHalfOfApiCallTimeout() {
        TransferProperties properties = new TransferProperties();
        properties.setHeartbeatTimeout(Duration.ofMinutes(3));

        Duration halfOfCallTimeout = properties.apiCallTimeout().dividedBy(2);

        assertThat(properties.apiCallAttemptTimeout()).isLessThanOrEqualTo(halfOfCallTimeout);
    }

    @Test
    void validate_rejectsAZeroHeartbeatTimeout() {
        TransferProperties properties = new TransferProperties();
        properties.setHeartbeatTimeout(Duration.ZERO);

        assertThatThrownBy(properties::validate).isInstanceOf(IllegalStateException.class);
    }

    @Test
    void validate_rejectsANegativeHeartbeatTimeout() {
        TransferProperties properties = new TransferProperties();
        properties.setHeartbeatTimeout(Duration.ofSeconds(-1));

        assertThatThrownBy(properties::validate).isInstanceOf(IllegalStateException.class);
    }
}
