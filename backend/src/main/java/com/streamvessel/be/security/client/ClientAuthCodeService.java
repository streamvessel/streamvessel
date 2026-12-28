package com.streamvessel.be.security.client;

import com.streamvessel.be.util.Base64Url;
import com.streamvessel.be.util.Sha256;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.dao.DataAccessException;
import org.springframework.stereotype.Service;

/**
 * Mints and redeems the one-shot code that carries a completed OAuth login back to a packaged
 * client. Only the code's SHA-256 hash is stored, as for the bearer tokens themselves.
 *
 * Deliberately not {@code @Transactional} anywhere: the claim and the purge are both
 * {@code REQUIRES_NEW}, and nesting one inside a caller's transaction holds two pooled connections
 * per call — a deadlock at three concurrent callers against {@code maximum-pool-size=5}. The
 * exchange handler must not be transactional either. Same rule as {@link ClientTokenService}.
 */
@Service
@RequiredArgsConstructor
@Slf4j
public class ClientAuthCodeService {

    /** The auth window is already open when the code is minted, so this only has to cover the redirect. */
    private static final Duration LIFETIME = Duration.ofSeconds(60);

    private static final int PURGE_BATCH_SIZE = 200;
    private static final SecureRandom RANDOM = new SecureRandom();

    private final ClientAuthCodeRepository repository;
    private final Clock clock;

    /** The plaintext code, which exists only for the length of the redirect that carries it. */
    public String mint(Long userId, String codeChallenge) {
        Instant now = clock.instant();
        try {
            repository.deleteExpiredBefore(now, PURGE_BATCH_SIZE);
        } catch (DataAccessException e) {
            // Housekeeping, not this sign-in: the user has already authenticated with the provider
            // by now, so a purge failure must not turn a completed login into a 500.
            log.warn("Auth code purge failed, continuing without it (userId={})", userId, e);
        }

        byte[] secret = new byte[32];
        RANDOM.nextBytes(secret);
        String plaintext = Base64Url.encode(secret);

        ClientAuthCode code = new ClientAuthCode();
        code.setUserId(userId);
        code.setCodeHash(Sha256.hex(plaintext));
        code.setCodeChallenge(codeChallenge);
        code.setCreatedAt(now);
        code.setExpiresAt(now.plus(LIFETIME));
        repository.save(code);
        return plaintext;
    }

    /**
     * The user id behind a valid code, or empty when the code is unknown, expired, already redeemed
     * or the verifier does not match.
     *
     * The code is claimed before the verifier is compared, so a failed exchange spends it
     * (OAuth 2.1's revoke-on-failed-exchange). Reordering the two would leave a code open to be
     * guessed at.
     */
    public Optional<Long> redeem(String code, String codeVerifier) {
        if (code == null || codeVerifier == null) {
            return Optional.empty();
        }
        String codeHash = Sha256.hex(code);
        if (repository.claim(codeHash, clock.instant()) == 0) {
            return Optional.empty();
        }
        return repository
                .findByCodeHash(codeHash)
                .filter(claimed -> matchesChallenge(claimed.getCodeChallenge(), codeVerifier))
                .map(ClientAuthCode::getUserId);
    }

    /** S256 only: the challenge is the Base64URL SHA-256 of the verifier, never the verifier itself. */
    private static boolean matchesChallenge(String storedChallenge, String codeVerifier) {
        String derived = Base64Url.encode(Sha256.bytes(codeVerifier));
        return MessageDigest.isEqual(
                derived.getBytes(StandardCharsets.UTF_8), storedChallenge.getBytes(StandardCharsets.UTF_8));
    }
}
