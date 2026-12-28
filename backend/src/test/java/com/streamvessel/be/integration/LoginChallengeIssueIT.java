package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assertions.assertTimeoutPreemptively;

import com.streamvessel.be.StreamVesselApplication;
import com.streamvessel.be.repository.LoginChallengeRepository;
import com.streamvessel.be.repository.entity.LoginChallengeEntity;
import com.streamvessel.be.security.otp.LoginChallengeService;
import com.streamvessel.be.security.otp.LoginCodeMailer;
import com.streamvessel.be.security.otp.OtpProperties;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Transaction-boundary behaviour of challenge issuing, against real PostgreSQL — the partial
 * unique index and which transaction each write lands in, neither visible to a mocked repository.
 */
@SpringBootTest(classes = StreamVesselApplication.class)
@ActiveProfiles("flyway-it")
class LoginChallengeIssueIT extends AbstractPostgresIT {

    /** Prod caps, not the profile's deliberately huge ones — the request caps are under test here. */
    private static final OtpProperties PROD_LIKE = new OtpProperties(600, (short) 5, 5, 20, 10, 3);

    @Autowired
    private LoginChallengeRepository repository;

    @Autowired
    private LoginChallengeService service;

    @Autowired
    private PasswordEncoder passwordEncoder;

    @Autowired
    private LoginCodeMailer mailer;

    @Autowired
    private TransactionTemplate tx;

    @BeforeEach
    void clear() {
        repository.deleteAll();
    }

    /**
     * Guards against {@code request()} itself gaining a surrounding transaction, which would make
     * retirement and the insert share one and reproduce the undetectable lock cycle
     * {@code retireStale} describes. It does <em>not</em> guard that method's {@code REQUIRES_NEW}:
     * with no ambient transaction, a downgrade to {@code REQUIRED} still opens one of its own.
     */
    @Test
    void issuingOverAStaleRowDoesNotDeadlock() {
        repository.saveAndFlush(
                challenge("returning@example.com", "stale-token", Instant.now().minusSeconds(60)));

        assertTimeoutPreemptively(
                Duration.ofSeconds(30), () -> service.request("returning@example.com", "203.0.113.5"));

        assertThat(repository.findLive("returning@example.com", Instant.now())).isPresent();
    }

    /**
     * A violation aborts the transaction it runs in, so were the insert to share the caller's, the
     * catch would run but the commit would still throw UnexpectedRollbackException.
     */
    @Test
    void aLostUniqueIndexRaceDoesNotPoisonTheCallersTransaction() {
        repository.saveAndFlush(
                challenge("racer@example.com", "winner-token", Instant.now().plusSeconds(600)));

        tx.executeWithoutResult(status -> {
            try {
                repository.saveAndFlush(challenge(
                        "racer@example.com", "loser-token", Instant.now().plusSeconds(600)));
            } catch (DataIntegrityViolationException expected) {
                // The loser swallows it and carries on, exactly as request() does.
            }
        });

        assertThat(repository.findLive("racer@example.com", Instant.now()))
                .get()
                .extracting(LoginChallengeEntity::getLinkTokenHash)
                .isEqualTo("winner-token");
    }

    /**
     * A silent no-op is the failure mode to guard, so every field below is re-read from Postgres
     * rather than from an entity that could look updated in memory while nothing reached the DB.
     */
    @Test
    void reissueRewritesCredentialsAndExtendsExpiryWithoutRefillingTheBudget() {
        service.request("reissue@example.com", "203.0.113.5");
        LoginChallengeEntity first =
                repository.findLive("reissue@example.com", Instant.now()).orElseThrow();
        // Spend part of the guessing budget: a reissue must not hand it back.
        tx.executeWithoutResult(status -> repository.spendAttempt(first.getId(), (short) 5));

        service.request("reissue@example.com", "203.0.113.5");
        LoginChallengeEntity second =
                repository.findLive("reissue@example.com", Instant.now()).orElseThrow();

        assertThat(repository.count()).isEqualTo(1);
        assertThat(second.getId()).isEqualTo(first.getId());
        assertThat(second.getCodeHash()).isNotEqualTo(first.getCodeHash());
        assertThat(second.getLinkTokenHash()).isNotEqualTo(first.getLinkTokenHash());
        assertThat(second.getResendCount()).isEqualTo((short) 1);
        // A resend at T+9m must not mail a code the email promises for ten minutes and the row
        // honours for sixty seconds.
        assertThat(second.getExpiresAt()).isAfter(first.getExpiresAt());
        // Still spent: the resend cap, not a refilled guessing budget, is what bounds lifetime.
        assertThat(second.getFailedAttempts()).isEqualTo((short) 1);
    }

    /** The cap lives in the statement's WHERE clause, so an exhausted budget stops the rewrite. */
    @Test
    void reissueStopsAtTheResendCap() {
        LoginChallengeEntity capped =
                challenge("capped@example.com", "capped-token", Instant.now().plusSeconds(600));
        capped.setResendCount((short) 3);
        repository.saveAndFlush(capped);

        int rows = repository.reissue(
                capped.getId(), "new-hash", "new-token", Instant.now().plusSeconds(600), 3);

        assertThat(rows).isZero();
        assertThat(repository.findLive("capped@example.com", Instant.now()))
                .get()
                .extracting(LoginChallengeEntity::getCodeHash)
                .isEqualTo("hash");
    }

    /**
     * countByEmailAndCreatedAtAfter is a derived query: bootstrap checks only that the name parses,
     * never that After (not Before) is the direction matching "the last hour". Every properties
     * file elsewhere sets the cap to 1000, so only a real count against a real threshold shows it.
     */
    @Test
    void thePerEmailRequestCapRejectsBeforeIssuingANewChallenge() {
        String email = "capped-by-email@example.com";
        for (int i = 0; i < PROD_LIKE.maxRequestsPerEmailPerHour(); i++) {
            repository.saveAndFlush(retiredChallenge(email, "email-cap-token-" + i, "203.0.113.9"));
        }

        serviceWith(PROD_LIKE).request(email, "203.0.113.9");

        assertThat(repository.findLive(email, Instant.now())).isEmpty();
        assertThat(repository.count()).isEqualTo(PROD_LIKE.maxRequestsPerEmailPerHour());
    }

    /** Same shape as the per-email cap, but keyed on the IP that a spread of addresses share. */
    @Test
    void thePerIpRequestCapRejectsBeforeIssuingANewChallenge() {
        String ip = "203.0.113.10";
        for (int i = 0; i < PROD_LIKE.maxRequestsPerIpPerHour(); i++) {
            repository.saveAndFlush(retiredChallenge("ip-cap-" + i + "@example.com", "ip-cap-token-" + i, ip));
        }
        String freshEmail = "not-yet-capped-by-email@example.com";

        serviceWith(PROD_LIKE).request(freshEmail, ip);

        assertThat(repository.findLive(freshEmail, Instant.now())).isEmpty();
        assertThat(repository.count()).isEqualTo(PROD_LIKE.maxRequestsPerIpPerHour());
    }

    private LoginChallengeService serviceWith(OtpProperties properties) {
        return new LoginChallengeService(repository, passwordEncoder, mailer, properties, Clock.systemUTC());
    }

    /** Consumed, so same-email seeds don't collide with the one-live-row-per-address index. */
    private LoginChallengeEntity retiredChallenge(String email, String token, String ip) {
        LoginChallengeEntity c = challenge(email, token, Instant.now());
        c.setClientIp(ip);
        c.setConsumedAt(Instant.now());
        return c;
    }

    /** Only a real database shows how many rows the bounded DELETE actually touched. */
    @Test
    void thePurgeDeletesAtMostOneBoundedBatch() {
        Instant ancient = Instant.now().minus(Duration.ofDays(10));
        for (int i = 0; i < 5; i++) {
            LoginChallengeEntity old = challenge("old" + i + "@example.com", "old-token-" + i, ancient);
            old.setCreatedAt(ancient);
            repository.saveAndFlush(old);
        }

        int deleted = repository.deleteOlderThan(Instant.now().minus(Duration.ofDays(5)), 2);

        assertThat(deleted).isEqualTo(2);
        assertThat(repository.count()).isEqualTo(3);
    }

    private LoginChallengeEntity challenge(String email, String token, Instant expiresAt) {
        LoginChallengeEntity c = new LoginChallengeEntity();
        c.setEmail(email);
        c.setCodeHash("hash");
        c.setLinkTokenHash(token);
        c.setClientIp("203.0.113.5");
        c.setFailedAttempts((short) 0);
        c.setResendCount((short) 0);
        c.setCreatedAt(Instant.now());
        c.setExpiresAt(expiresAt);
        return c;
    }
}
