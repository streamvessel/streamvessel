package com.streamvessel.be.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.streamvessel.be.util.MutableClock;
import java.time.Duration;
import java.time.Instant;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;
import software.amazon.awssdk.auth.credentials.AwsCredentials;
import software.amazon.awssdk.auth.credentials.AwsSessionCredentials;

/** The failure pause and dropping refused keys; renewal itself is covered through its callers. */
class RenewingSessionTest {

    private final MutableClock clock = new MutableClock(Instant.parse("2026-12-11T10:00:00Z"));
    private final AtomicInteger trades = new AtomicInteger();
    private volatile boolean stsDown;

    private AwsSessionCredentials trade() {
        trades.incrementAndGet();
        if (stsDown) {
            throw new IllegalStateException("STS is down");
        }
        return AwsSessionCredentials.builder()
                .accessKeyId("AK" + trades.get())
                .secretAccessKey("secret")
                .sessionToken("session")
                .expirationTime(clock.instant().plus(Duration.ofMinutes(15)))
                .build();
    }

    @Test
    void callersWithNoKeysGetTheFailedTradeAgainDuringThePause() {
        RenewingSession session = new RenewingSession(this::trade, Duration.ofMinutes(2), Duration.ofSeconds(5), clock);
        stsDown = true;

        assertThatThrownBy(session::forRequest).hasMessage("STS is down");
        assertThatThrownBy(session::forRequest).hasMessage("STS is down");
        assertThat(trades).hasValue(1);

        clock.advance(Duration.ofSeconds(6));
        stsDown = false;
        assertThat(session.forRequest().accessKeyId()).isEqualTo("AK2");
    }

    @Test
    void withNoPauseEveryCallerTradesAgain() {
        RenewingSession session = new RenewingSession(this::trade, Duration.ofMinutes(2), Duration.ZERO, clock);
        stsDown = true;

        assertThatThrownBy(session::forRequest).hasMessage("STS is down");
        assertThatThrownBy(session::forRequest).hasMessage("STS is down");
        assertThat(trades).hasValue(2);
    }

    @Test
    void droppedKeysAreTradedAnew() {
        RenewingSession session = new RenewingSession(this::trade, Duration.ofMinutes(2), Duration.ofSeconds(5), clock);
        AwsCredentials refused = session.forRequest();

        session.drop(refused);

        assertThat(session.forRequest().accessKeyId()).isEqualTo("AK2");
    }

    @Test
    void droppingKeysAlreadyReplacedKeepsTheNewOnes() {
        RenewingSession session = new RenewingSession(this::trade, Duration.ofMinutes(2), Duration.ofSeconds(5), clock);
        AwsCredentials first = session.forRequest();
        session.drop(first);
        AwsCredentials second = session.forRequest();

        session.drop(first);

        assertThat(session.forRequest()).isSameAs(second);
    }
}
