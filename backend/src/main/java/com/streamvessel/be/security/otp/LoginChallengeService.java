package com.streamvessel.be.security.otp;

import com.streamvessel.be.email.EmailDeliveryException;
import com.streamvessel.be.repository.LoginChallengeRepository;
import com.streamvessel.be.repository.entity.LoginChallengeEntity;
import com.streamvessel.be.util.Base64Url;
import com.streamvessel.be.util.Emails;
import com.streamvessel.be.util.Sha256;
import java.security.SecureRandom;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Optional;
import lombok.extern.slf4j.Slf4j;
import org.springframework.dao.DataAccessException;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;

@Service
@Slf4j
public class LoginChallengeService {

    private static final SecureRandom RANDOM = new SecureRandom();
    private static final int LINK_TOKEN_BYTES = 32;
    /** How much housekeeping one login pays for. */
    private static final int PURGE_BATCH_SIZE = 500;
    /**
     * Not configurable: the daily failure cap sums failures over the last 24h, retired rows
     * included, so a shorter retention would silently under-count it. 48h leaves headroom.
     */
    private static final long RETENTION_SECONDS = 172800;
    /** Not configurable: {@code (int) Math.pow(10, n)} in {@link #randomCode()} overflows at 10. */
    private static final int CODE_LENGTH = 6;

    private final LoginChallengeRepository repository;
    private final PasswordEncoder passwordEncoder;
    private final LoginCodeMailer mailer;
    private final OtpProperties properties;
    private final Clock clock;

    public LoginChallengeService(
            LoginChallengeRepository repository,
            PasswordEncoder passwordEncoder,
            LoginCodeMailer mailer,
            OtpProperties properties,
            Clock clock) {
        this.repository = repository;
        this.passwordEncoder = passwordEncoder;
        this.mailer = mailer;
        this.properties = properties;
        this.clock = clock;
    }

    /**
     * Deliberately not {@code @Transactional}: every write below carries its own
     * {@code REQUIRES_NEW} on the repository, so a login holds one pooled connection at a time and
     * none at all across the outbound mail call. Every rejection below is silent — nothing may
     * reveal whether the address exists or is throttled.
     */
    public void request(String rawEmail, String clientIp) {
        String email = Emails.normalize(rawEmail);
        Instant now = clock.instant();

        // Before any write: throttled traffic is the traffic an attacker controls, and it must
        // not buy them housekeeping transactions.
        if (rateLimited(email, clientIp, now)) {
            return;
        }

        try {
            repository.deleteOlderThan(now.minusSeconds(RETENTION_SECONDS), PURGE_BATCH_SIZE);
        } catch (DataAccessException e) {
            // Housekeeping, not this login: a DB error here must not fail the request. Narrow to
            // DataAccessException so a bug in the call itself still surfaces; WARN so a
            // persistently failing purge is noticed.
            log.warn("Login challenge purge failed, continuing without it (email={}, ip={})", email, clientIp, e);
        }
        // Must precede findLive: an expired or exhausted row still occupies the single slot the
        // partial unique index allows, so leaving it there locks the address out entirely.
        repository.retireStale(email, now, properties.maxAttempts());

        String code = randomCode();
        String linkToken = randomLinkToken();

        LoginChallengeEntity challenge = repository.findLive(email, now).orElse(null);
        if (challenge != null) {
            // Reissue into the same row, as one statement: nothing to dirty-check, so holding no
            // transaction here costs nothing. 0 rows means the resend cap is spent or a concurrent
            // verify consumed the row — the statement checks and spends atomically.
            if (repository.reissue(
                            challenge.getId(),
                            passwordEncoder.encode(code),
                            Sha256.hex(linkToken),
                            now.plusSeconds(properties.ttlSeconds()),
                            properties.maxResendsPerChallenge())
                    == 0) {
                log.info(
                        "Login challenge reissue affected no rows: resend cap reached or "
                                + "already consumed (email={}, ip={})",
                        email,
                        clientIp);
                return;
            }
        } else {
            challenge = new LoginChallengeEntity();
            challenge.setEmail(email);
            challenge.setCodeHash(passwordEncoder.encode(code));
            challenge.setLinkTokenHash(Sha256.hex(linkToken));
            challenge.setClientIp(clientIp);
            challenge.setFailedAttempts((short) 0);
            challenge.setResendCount((short) 0);
            challenge.setCreatedAt(now);
            challenge.setExpiresAt(now.plusSeconds(properties.ttlSeconds()));
            try {
                repository.saveAndFlush(challenge);
            } catch (DataIntegrityViolationException e) {
                // Concurrent first requests race on uq_login_challenges_live_email; a 500 for the
                // loser would also reveal that a challenge exists.
                log.info("Login challenge creation lost the unique-index race (email={}, ip={})", email, clientIp);
                return;
            }
        }

        try {
            mailer.send(email, code, linkToken);
        } catch (EmailDeliveryException e) {
            // The row is already committed, so a provider outage must not 500 the endpoint. Log
            // that a send failed, never the code or link token.
            log.warn("Login challenge email failed to send (email={}, ip={})", email, clientIp, e);
        }
    }

    /**
     * Also not {@code @Transactional}: the BCrypt compare below is ~100ms of CPU, and a transaction
     * spanning it would pin a pooled connection and the challenge row's lock for its duration.
     *
     * @return the verified email, or empty on any failure. Callers must not distinguish
     *         the failure reasons to the client.
     */
    public Optional<String> verifyCode(String rawEmail, String code, String clientIp) {
        String email = Emails.normalize(rawEmail);
        Instant now = clock.instant();

        // Checked first: per-challenge caps do not bound guessing across challenges, this does.
        if (repository.countFailuresSince(email, now.minus(Duration.ofDays(1)))
                >= properties.maxFailuresPerEmailPerDay()) {
            log.warn("Login verification rejected, daily failure cap reached (email={}, ip={})", email, clientIp);
            return Optional.empty();
        }

        LoginChallengeEntity challenge = repository.findLive(email, now).orElse(null);
        if (challenge == null) {
            log.info("Login verification rejected, no live challenge (email={}, ip={})", email, clientIp);
            return Optional.empty();
        }

        // Spend before comparing: parallel guesses would otherwise all read the same budget.
        if (repository.spendAttempt(challenge.getId(), properties.maxAttempts()) == 0) {
            log.warn("Login verification rejected, attempt budget exhausted (email={}, ip={})", email, clientIp);
            return Optional.empty();
        }
        if (!passwordEncoder.matches(code, challenge.getCodeHash())) {
            // INFO: one wrong code is a typo, and the caps above are what catch volume.
            log.info("Login verification rejected, wrong code (email={}, ip={})", email, clientIp);
            return Optional.empty();
        }
        // A correct code is not a failure — hand the attempt back before burning the row.
        repository.refundAttempt(challenge.getId());
        return burn(challenge, now, clientIp);
    }

    /**
     * Same opaque contract as {@link #verifyCode}: empty means "no", never why.
     *
     * <p>The token is unguessable, so this path neither spends an attempt nor consults the daily
     * failure cap: bad links must not exhaust the budget of the code sharing the row, and wrong
     * code guesses must not disable a valid link.
     */
    public Optional<String> verifyLink(String token, String clientIp) {
        Instant now = clock.instant();
        LoginChallengeEntity challenge =
                repository.findLiveByLinkTokenHash(Sha256.hex(token), now).orElse(null);
        if (challenge == null) {
            // No row, so no address to name — expired, replayed and invented tokens all land here.
            log.info("Login link rejected, no live challenge (ip={})", clientIp);
            return Optional.empty();
        }
        return burn(challenge, now, clientIp);
    }

    /** Consuming either credential burns the row — the other must not stay live. */
    private Optional<String> burn(LoginChallengeEntity challenge, Instant now, String clientIp) {
        if (repository.burn(challenge.getId(), now) == 0) {
            // Usually a double-clicked link rather than an attack, hence INFO.
            log.info("Login verification lost the burn race (email={}, ip={})", challenge.getEmail(), clientIp);
            return Optional.empty();
        }
        return Optional.of(challenge.getEmail());
    }

    private boolean rateLimited(String email, String clientIp, Instant now) {
        Instant hourAgo = now.minus(Duration.ofHours(1));
        if (repository.countByEmailAndCreatedAtAfter(email, hourAgo) >= properties.maxRequestsPerEmailPerHour()) {
            // One address asking repeatedly is usually an impatient user — not alertable.
            log.info("Login challenge suppressed by the per-email rate limit (email={}, ip={})", email, clientIp);
            return true;
        }
        if (repository.countByClientIpAndCreatedAtAfter(clientIp, hourAgo) >= properties.maxRequestsPerIpPerHour()) {
            // One source across many addresses is mail-bombing or enumeration shaped.
            log.warn("Login challenge suppressed by the per-IP rate limit (email={}, ip={})", email, clientIp);
            return true;
        }
        return false;
    }

    private String randomCode() {
        int bound = (int) Math.pow(10, CODE_LENGTH);
        return String.format("%0" + CODE_LENGTH + "d", RANDOM.nextInt(bound));
    }

    private String randomLinkToken() {
        byte[] bytes = new byte[LINK_TOKEN_BYTES];
        RANDOM.nextBytes(bytes);
        return Base64Url.encode(bytes);
    }
}
