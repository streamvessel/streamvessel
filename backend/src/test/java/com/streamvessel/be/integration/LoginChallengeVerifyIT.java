package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.StreamVesselApplication;
import com.streamvessel.be.repository.LoginChallengeRepository;
import com.streamvessel.be.repository.entity.LoginChallengeEntity;
import com.streamvessel.be.security.otp.LoginChallengeService;
import com.streamvessel.be.security.otp.LoginCodeMailer;
import com.streamvessel.be.security.otp.OtpProperties;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Clock;
import java.time.Instant;
import java.util.HexFormat;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.atomic.AtomicReference;
import java.util.stream.IntStream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Verification against real PostgreSQL: whether a write reached the database at all, whether the
 * attempt guard survives parallel guesses, and where the transaction boundaries actually fall.
 */
@SpringBootTest(classes = StreamVesselApplication.class)
@ActiveProfiles("flyway-it")
class LoginChallengeVerifyIT extends AbstractPostgresIT {

    private static final String EMAIL = "verify@example.com";
    private static final String CODE = "123456";
    private static final String LINK_TOKEN = "link-token-value";
    private static final String IP = "203.0.113.5";
    private static final String LINK_TOKEN_HASH = sha256Hex(LINK_TOKEN);

    /** Prod caps, not the profile's deliberately huge ones — the daily cap is under test here. */
    private static final OtpProperties PROD_LIKE = new OtpProperties(600, (short) 5, 5, 20, 10, 3);

    @Autowired
    private LoginChallengeRepository repository;

    @Autowired
    private LoginChallengeService service;

    @Autowired
    private LoginCodeMailer mailer;

    @Autowired
    private PasswordEncoder passwordEncoder;

    @Autowired
    private PlatformTransactionManager transactionManager;

    private TransactionTemplate callerTransaction;
    private TransactionTemplate separateTransaction;

    @BeforeEach
    void clear() {
        repository.deleteAll();
        callerTransaction = new TransactionTemplate(transactionManager);
        separateTransaction = new TransactionTemplate(transactionManager);
        separateTransaction.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
    }

    /** A mocked repository shows the call was made; only a real database shows the write landed. */
    @Test
    void aCorrectCodeBurnsTheRowAndHandsTheAttemptBack() {
        long id = seedLiveChallenge();

        assertThat(service.verifyCode("  Verify@Example.COM ", CODE, IP)).contains(EMAIL);

        LoginChallengeEntity row = repository.findById(id).orElseThrow();
        assertThat(row.getConsumedAt()).isNotNull();
        assertThat(row.getFailedAttempts()).isEqualTo((short) 0); // spent, then refunded
    }

    @Test
    void consumingTheLinkKillsTheCodeOnTheSameRow() {
        long id = seedLiveChallenge();

        assertThat(service.verifyLink(LINK_TOKEN, IP)).contains(EMAIL);

        assertThat(service.verifyCode(EMAIL, CODE, IP)).isEmpty();
        // The token is unguessable, so following a link must not eat the code's guessing budget.
        assertThat(repository.findById(id).orElseThrow().getFailedAttempts()).isEqualTo((short) 0);
    }

    @Test
    void consumingTheCodeKillsTheLink() {
        seedLiveChallenge();

        assertThat(service.verifyCode(EMAIL, CODE, IP)).contains(EMAIL);

        assertThat(service.verifyLink(LINK_TOKEN, IP)).isEmpty();
    }

    /** Only real row locks can show that parallel guesses do not all pass the same guard. */
    @Test
    void parallelGuessesCannotOverspendTheAttemptBudget() throws Exception {
        long id = seedLiveChallenge();
        CountDownLatch start = new CountDownLatch(1);
        Callable<Optional<String>> guess = () -> {
            start.await();
            return service.verifyCode(EMAIL, "000000", IP);
        };

        List<Future<Optional<String>>> results;
        try (ExecutorService pool = Executors.newFixedThreadPool(8)) {
            results = IntStream.range(0, 8).mapToObj(i -> pool.submit(guess)).toList();
            start.countDown();
        }

        for (Future<Optional<String>> result : results) {
            assertThat(result.get()).isEmpty();
        }
        assertThat(repository.findById(id).orElseThrow().getFailedAttempts()).isEqualTo((short) 5);
    }

    /**
     * The cap sums failures across every row in the window, retired ones included — otherwise an
     * attacker gets a fresh budget each time a challenge expires.
     */
    @Test
    void theDailyFailureCapCountsRetiredRowsAndRejectsBeforeSpending() {
        seedRetiredChallenge("retired-token-hash-1", (short) 5);
        seedRetiredChallenge("retired-token-hash-2", (short) 5);
        long id = seedLiveChallenge();

        // Live challenge, correct code: only the daily cap can reject this.
        assertThat(serviceWith(passwordEncoder).verifyCode(EMAIL, CODE, IP)).isEmpty();

        LoginChallengeEntity row = repository.findById(id).orElseThrow();
        assertThat(row.getConsumedAt()).isNull();
        assertThat(row.getFailedAttempts()).isEqualTo((short) 0);
    }

    /**
     * The exemption documented on {@code LoginChallengeService#verifyLink}: without it, ten wrong
     * code guesses would lock an address out of passwordless login for a full day, and a refactor
     * that "made verify consistent" by adding the check would ship green everywhere else.
     */
    @Test
    void theDailyFailureCapDoesNotBlockAValidMagicLink() {
        seedRetiredChallenge("retired-token-hash-1", (short) 5);
        seedRetiredChallenge("retired-token-hash-2", (short) 5);
        long id = seedLiveChallenge();

        assertThat(serviceWith(passwordEncoder).verifyLink(LINK_TOKEN, IP)).contains(EMAIL);

        assertThat(repository.findById(id).orElseThrow().getConsumedAt()).isNotNull();
    }

    /**
     * Nothing may hold a pooled connection across the BCrypt compare. Observable form: the spend
     * has already committed when the compare runs, read here from a separate transaction. The
     * service is constructed, not injected — unproxied, so no transaction wraps the verify path.
     */
    @Test
    void theAttemptIsCommittedBeforeTheExpensiveCompareRuns() {
        long id = seedLiveChallenge();
        AtomicReference<Short> seenMidCompare = new AtomicReference<>();
        PasswordEncoder observing = new PasswordEncoder() {
            @Override
            public String encode(CharSequence rawPassword) {
                return passwordEncoder.encode(rawPassword);
            }

            @Override
            public boolean matches(CharSequence rawPassword, String encodedPassword) {
                seenMidCompare.set(separateTransaction.execute(
                        status -> repository.findById(id).orElseThrow().getFailedAttempts()));
                return passwordEncoder.matches(rawPassword, encodedPassword);
            }
        };

        assertThat(serviceWith(observing).verifyCode(EMAIL, CODE, IP)).contains(EMAIL);

        assertThat(seenMidCompare.get()).isEqualTo((short) 1);
    }

    /**
     * Were the burn to join the caller's transaction, a request that failed after verifying would
     * roll the row back to unconsumed and hand the link out for replay.
     */
    @Test
    void aBurnSurvivesTheCallersRollback() {
        long id = seedLiveChallenge();

        callerTransaction.executeWithoutResult(status -> {
            assertThat(service.verifyLink(LINK_TOKEN, IP)).contains(EMAIL);
            status.setRollbackOnly();
        });

        assertThat(repository.findById(id).orElseThrow().getConsumedAt()).isNotNull();
    }

    private LoginChallengeService serviceWith(PasswordEncoder encoder) {
        return new LoginChallengeService(repository, encoder, mailer, PROD_LIKE, Clock.systemUTC());
    }

    private long seedLiveChallenge() {
        LoginChallengeEntity challenge = challenge(LINK_TOKEN_HASH, (short) 0);
        challenge.setExpiresAt(Instant.now().plusSeconds(600));
        repository.saveAndFlush(challenge);
        return challenge.getId();
    }

    /** Consumed, so it neither serves a login nor occupies the one live slot per address. */
    private void seedRetiredChallenge(String linkTokenHash, short failedAttempts) {
        LoginChallengeEntity challenge = challenge(linkTokenHash, failedAttempts);
        challenge.setExpiresAt(Instant.now());
        challenge.setConsumedAt(Instant.now());
        repository.saveAndFlush(challenge);
    }

    private LoginChallengeEntity challenge(String linkTokenHash, short failedAttempts) {
        LoginChallengeEntity challenge = new LoginChallengeEntity();
        challenge.setEmail(EMAIL);
        challenge.setCodeHash(passwordEncoder.encode(CODE));
        challenge.setLinkTokenHash(linkTokenHash);
        challenge.setClientIp("203.0.113.5");
        challenge.setFailedAttempts(failedAttempts);
        challenge.setResendCount((short) 0);
        challenge.setCreatedAt(Instant.now());
        return challenge;
    }

    /** The lookup hash, computed independently of the production helper (another package). */
    private static String sha256Hex(String value) {
        try {
            return HexFormat.of()
                    .formatHex(MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }
}
