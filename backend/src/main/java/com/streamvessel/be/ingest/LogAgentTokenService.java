package com.streamvessel.be.ingest;

import com.streamvessel.be.util.Base64Url;
import com.streamvessel.be.util.Sha256;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.HexFormat;
import java.util.List;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.dao.DataAccessException;
import org.springframework.stereotype.Service;

/**
 * Client-credentials exchange and {@code svla_} verification.
 *
 * Deliberately not {@code @Transactional} anywhere, and its callers must not be: the purge is
 * {@code REQUIRES_NEW}, and nesting it holds two pooled connections per call — the deadlock at
 * three concurrent callers described in docs/design-notes/client-token-auth.md.
 */
@Service
@RequiredArgsConstructor
@Slf4j
public class LogAgentTokenService {

    public static final String TOKEN_PREFIX = "svla_";
    private static final int PURGE_BATCH_SIZE = 200;
    private static final Duration TOUCH_INTERVAL = Duration.ofMinutes(1);
    private static final SecureRandom RANDOM = new SecureRandom();
    /** Compared against when the client id is unknown, so that path hashes and compares too. */
    private static final byte[] NO_SECRET = new byte[32];

    private final LogAgentRepository agents;
    private final LogAgentSecretRepository secrets;
    private final LogAgentAccessTokenRepository tokens;
    private final Clock clock;

    public record IssuedToken(String plaintext, long expiresInSeconds) {
        // The generated toString() would print a working credential.
        @Override
        public String toString() {
            return "IssuedToken[expiresIn=" + expiresInSeconds + "]";
        }
    }

    /**
     * {@code knownClient} says whether the client id names a live agent, so the caller counts
     * failures only against real client ids and a flood of invented ones cannot fill the limiter.
     */
    public record Issue(Optional<IssuedToken> token, boolean knownClient) {}

    /**
     * Empty is {@code invalid_client}: unknown client, revoked agent, and a secret that is wrong,
     * deleted or expired are one answer, since telling them apart says which client ids exist.
     */
    public Issue issue(String clientId, String presentedSecret) {
        Instant now = clock.instant();
        byte[] presented = Sha256.bytes(presentedSecret);
        Optional<LogAgent> agent = agents.findByClientId(clientId).filter(a -> !a.isRevoked());
        List<LogAgentSecret> candidates =
                agent.map(a -> secrets.findByAgentId(a.getId())).orElse(List.of());

        LogAgentSecret matched = null;
        if (candidates.isEmpty()) {
            MessageDigest.isEqual(presented, NO_SECRET);
        }
        // Every candidate is compared, without an early exit.
        for (LogAgentSecret candidate : candidates) {
            boolean equal = MessageDigest.isEqual(presented, HexFormat.of().parseHex(candidate.getSecretHash()));
            if (equal && candidate.isLive(now)) {
                matched = candidate;
            }
        }
        if (matched == null) {
            return new Issue(Optional.empty(), agent.isPresent());
        }

        purgeExpired(now);
        secrets.touch(matched.getId(), now, now.minus(TOUCH_INTERVAL));

        byte[] secret = new byte[32];
        RANDOM.nextBytes(secret);
        String plaintext = TOKEN_PREFIX + Base64Url.encode(secret);
        LogAgentAccessToken token = new LogAgentAccessToken();
        token.setTokenHash(Sha256.hex(plaintext));
        token.setAgentId(matched.getAgentId());
        token.setSecretId(matched.getId());
        token.setExpiresAt(now.plus(IngestProperties.TOKEN_LIFETIME));
        tokens.save(token);
        return new Issue(Optional.of(new IssuedToken(plaintext, IngestProperties.TOKEN_LIFETIME.toSeconds())), true);
    }

    /**
     * The token's agent, revoked or not: one read joining token, agent and secret, so revocation
     * is seen on every request and a token minted while its secret was being deleted dies with it.
     * Empty when the token is unknown, expired, or its secret is gone.
     */
    public Optional<LogAgent> verify(String presented) {
        return tokens.findAgentByToken(Sha256.hex(presented), clock.instant());
    }

    private void purgeExpired(Instant now) {
        try {
            tokens.deleteExpiredBefore(now, PURGE_BATCH_SIZE);
        } catch (DataAccessException e) {
            // Housekeeping, not this request: a purge failure must not cost the agent its token.
            log.warn("Log agent token purge failed, continuing without it", e);
        }
    }
}
