package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.StreamVesselApplication;
import com.streamvessel.be.repository.LoginChallengeRepository;
import com.streamvessel.be.repository.entity.LoginChallengeEntity;
import java.time.Duration;
import java.time.Instant;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Every write on {@link LoginChallengeRepository} commits in a transaction of its own.
 *
 * <p>A degradation of {@code REQUIRES_NEW} to {@code REQUIRED} is silent — the writes still happen,
 * just in the caller's transaction — so rolling the caller back and finding the write anyway is the
 * only thing that tells the two apart. Covers the propagation for every write at once, so one added
 * without the annotation cannot slip through.
 */
@SpringBootTest(classes = StreamVesselApplication.class)
@ActiveProfiles("flyway-it")
class LoginChallengeWriteTransactionIT extends AbstractPostgresIT {

    @Autowired
    private LoginChallengeRepository repository;

    @Autowired
    private TransactionTemplate tx;

    @BeforeEach
    void clear() {
        repository.deleteAll();
    }

    @Test
    void everyWriteSurvivesTheCallersRollback() {
        Instant now = Instant.now();
        LoginChallengeEntity live = repository.saveAndFlush(challenge("live@example.com", now.plusSeconds(600), now));
        LoginChallengeEntity expired =
                repository.saveAndFlush(challenge("expired@example.com", now.minusSeconds(60), now));
        LoginChallengeEntity ancient = repository.saveAndFlush(
                challenge("ancient@example.com", now.plusSeconds(600), now.minus(Duration.ofDays(10))));

        tx.executeWithoutResult(status -> {
            assertThat(repository.spendAttempt(live.getId(), (short) 5)).isOne();
            assertThat(repository.reissue(live.getId(), "reissued-hash", "reissued-token", now.plusSeconds(600), 3))
                    .isOne();
            assertThat(repository.retireStale("expired@example.com", Instant.now(), (short) 5))
                    .isOne();
            assertThat(repository.deleteOlderThan(now.minus(Duration.ofDays(5)), 500))
                    .isOne();
            repository.saveAndFlush(challenge("inserted@example.com", now.plusSeconds(600), now));
            status.setRollbackOnly();
        });

        LoginChallengeEntity spent = repository.findById(live.getId()).orElseThrow();
        assertThat(spent.getFailedAttempts()).isEqualTo((short) 1);
        assertThat(spent.getCodeHash()).isEqualTo("reissued-hash");
        assertThat(repository.findById(expired.getId()).orElseThrow().getConsumedAt())
                .isNotNull();
        assertThat(repository.findById(ancient.getId())).isEmpty();
        assertThat(repository.findLive("inserted@example.com", Instant.now())).isPresent();

        // Separately, because refunding needs the spend to have landed and burning ends the row.
        tx.executeWithoutResult(status -> {
            assertThat(repository.refundAttempt(live.getId())).isOne();
            assertThat(repository.burn(live.getId(), Instant.now())).isOne();
            status.setRollbackOnly();
        });

        LoginChallengeEntity burned = repository.findById(live.getId()).orElseThrow();
        assertThat(burned.getFailedAttempts()).isEqualTo((short) 0);
        assertThat(burned.getConsumedAt()).isNotNull();
    }

    private LoginChallengeEntity challenge(String email, Instant expiresAt, Instant createdAt) {
        LoginChallengeEntity c = new LoginChallengeEntity();
        c.setEmail(email);
        c.setCodeHash("hash");
        c.setLinkTokenHash(email + "-token");
        c.setClientIp("203.0.113.5");
        c.setFailedAttempts((short) 0);
        c.setResendCount((short) 0);
        c.setCreatedAt(createdAt);
        c.setExpiresAt(expiresAt);
        return c;
    }
}
