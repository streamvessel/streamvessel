package com.streamvessel.be.security.client;

import com.streamvessel.be.util.Base64Url;
import com.streamvessel.be.util.Sha256;
import java.security.SecureRandom;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Optional;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.dao.DataAccessException;
import org.springframework.stereotype.Service;

/**
 * Deliberately not {@code @Transactional} anywhere: {@code deleteExpiredBefore} is
 * {@code REQUIRES_NEW}, and nesting that inside a caller's transaction holds two pooled
 * connections per call — a deadlock at three concurrent callers against a pool of five.
 * {@code LoginChallengeService} is the same pattern for the same reason.
 */
@Service
@RequiredArgsConstructor
@Slf4j
public class ClientTokenService {

    public static final String TOKEN_PREFIX = "svcs_";
    private static final Duration LIFETIME = Duration.ofDays(30);
    private static final int PURGE_BATCH_SIZE = 200;
    private static final SecureRandom RANDOM = new SecureRandom();

    private final ClientAccessTokenRepository repository;
    private final Clock clock;

    public MintedClientToken mint(Long userId) {
        Instant now = clock.instant();
        try {
            repository.deleteExpiredBefore(now, PURGE_BATCH_SIZE);
        } catch (DataAccessException e) {
            // Housekeeping, not this sign-in: the OTP code is already burned by the time we get
            // here, so a purge failure must not turn a completed login into a 500 and cost the
            // user their code. Same call as LoginChallengeService.request, same reason.
            log.warn("Client token purge failed, continuing without it (userId={})", userId, e);
        }

        byte[] secret = new byte[32];
        RANDOM.nextBytes(secret);
        String plaintext = TOKEN_PREFIX + Base64Url.encode(secret);

        ClientAccessToken token = new ClientAccessToken();
        token.setUserId(userId);
        token.setTokenHash(Sha256.hex(plaintext));
        token.setCreatedAt(now);
        token.setExpiresAt(now.plus(LIFETIME));
        return new MintedClientToken(repository.save(token), plaintext);
    }

    /** Empty when the token is unknown, revoked or expired. */
    public Optional<ClientAccessToken> verify(String presented) {
        Instant now = clock.instant();
        return repository
                .findByTokenHash(Sha256.hex(presented))
                .filter(t -> t.getRevokedAt() == null)
                .filter(t -> t.getExpiresAt().isAfter(now));
    }

    /** The caller must already have proven {@code tokenId} is theirs (it comes from the presented
     *  bearer token); this does no ownership check of its own. */
    public void revoke(UUID tokenId) {
        repository.findById(tokenId).ifPresent(token -> {
            token.setRevokedAt(clock.instant());
            repository.save(token);
        });
    }
}
