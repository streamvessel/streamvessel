package com.streamvessel.be.recording.oauth;

import com.streamvessel.be.recording.CompanyConnectionsOffException;
import com.streamvessel.be.recording.ReauthorizeRequiredException;
import com.streamvessel.be.recording.token.OAuthConnectionToken;
import com.streamvessel.be.recording.token.OAuthConnectionTokenRepository;
import com.streamvessel.be.security.EncryptorService;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Objects;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Function;
import lombok.extern.slf4j.Slf4j;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Holds one provider's connection tokens (rows of {@code oauth_connection_tokens} with its
 * {@code provider}) and hands out a usable access token. Each provider subclasses it with its token
 * endpoint and its reauthorize error.
 *
 * A refresh runs under the row's {@code FOR UPDATE} lock and re-reads the expiry there: Zoom's
 * refresh tokens are single-use, so a second refresh with the same one burns the grant, and the lock
 * keeps any provider from refreshing twice at once. An {@code invalid_grant} marks the grant revoked,
 * committed before the 409, until the user signs in again. A refresh that answers no refresh token
 * (Webex may) keeps the one the row holds.
 */
@Slf4j
public abstract class OAuthTokenService<K extends GrantKind> {

    /** Refresh this long before the provider's expiry, so a token never lapses mid-request. */
    static final Duration EARLY = Duration.ofMinutes(2);

    private final String provider;
    private final OAuthConnectionTokenRepository tokens;
    private final EncryptorService encryptor;
    private final TransactionTemplate transactions;
    private final Clock clock;
    private final Function<String, K> kindParser;

    protected OAuthTokenService(
            String provider,
            OAuthConnectionTokenRepository tokens,
            EncryptorService encryptor,
            PlatformTransactionManager transactionManager,
            Clock clock,
            Function<String, K> kindParser) {
        this.provider = provider;
        this.tokens = tokens;
        this.encryptor = encryptor;
        this.transactions = new TransactionTemplate(transactionManager);
        // Its own transaction, so a revocation commits even when the caller's rolls back.
        this.transactions.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        this.clock = clock;
        this.kindParser = kindParser;
    }

    /** Whether this process holds a client for either kind, so it can refresh tokens at all. */
    public abstract boolean configured();

    /** Whether this server lets connections of {@code kind} be made and used. */
    public abstract boolean offers(K kind);

    /** The provider's name as users read it, e.g. {@code Zoom}. */
    protected abstract String displayName();

    /** The provider's answer to a refresh with the client of {@code kind}. */
    protected abstract OAuthTokens refreshWith(K kind, String refreshToken);

    /** Whether the token endpoint refused the grant itself, which only a new sign-in fixes. */
    protected abstract boolean isInvalidGrant(RuntimeException failure);

    /** The provider's 409 for a connection whose grant is gone. */
    public abstract ReauthorizeRequiredException reauthorize(UUID connectionId);

    /** Refuses a kind this server does not offer. */
    public void requireOffered(K kind) {
        if (!offers(kind)) {
            throw new CompanyConnectionsOffException(displayName());
        }
    }

    /** Whether the connection's kind is offered; true when it holds no grant, which is another failure. */
    public boolean offered(UUID connectionId) {
        return tokens.findById(connectionId)
                .map(row -> offers(kindParser.apply(row.getGrantKind())))
                .orElse(true);
    }

    /**
     * The stored grant, or a 409 when there is none, it is revoked, or its kind is not offered here.
     * Every use of a connection's token passes through this; {@link #held} alone does not, so that a
     * deleted connection is always cleaned up at the provider.
     */
    public OAuthConnectionToken grant(UUID connectionId) {
        OAuthConnectionToken row = tokens.findById(connectionId).orElseThrow(() -> reauthorize(connectionId));
        requireOffered(kindParser.apply(row.getGrantKind()));
        if (row.revoked()) {
            throw reauthorize(connectionId);
        }
        return row;
    }

    public K kindOf(UUID connectionId) {
        return kindParser.apply(grant(connectionId).getGrantKind());
    }

    /** The kind the connection was granted as, revoked or not; 409 only when no grant was ever kept. */
    public K storedKind(UUID connectionId) {
        return tokens.findById(connectionId)
                .map(row -> kindParser.apply(row.getGrantKind()))
                .orElseThrow(() -> reauthorize(connectionId));
    }

    /** A token valid for at least {@link #EARLY}, refreshing it first when it is not. */
    public String accessToken(UUID connectionId) {
        OAuthConnectionToken row = grant(connectionId);
        if (fresh(row)) {
            return decrypt(row.getAccessToken(), row);
        }
        return refresh(connectionId, null);
    }

    /**
     * Refreshes under the row lock. {@code rejected} is a token the provider just answered 401 to:
     * when the row already holds another, fresh one, someone refreshed meanwhile and that one is
     * returned instead of spending the refresh token again. Null refreshes only when the stored one is
     * stale.
     */
    public String refresh(UUID connectionId, String rejected) {
        Outcome outcome = transactions.execute(status -> {
            OAuthConnectionToken row = tokens.findForUpdate(connectionId).orElse(null);
            if (row == null || row.revoked()) {
                return Outcome.REVOKED_OUTCOME;
            }
            String current = decrypt(row.getAccessToken(), row);
            boolean stillGood = fresh(row) && (rejected == null || !Objects.equals(current, rejected));
            if (stillGood) {
                return new Outcome(current);
            }
            OAuthTokens next;
            try {
                next = refreshWith(kindParser.apply(row.getGrantKind()), decrypt(row.getRefreshToken(), row));
            } catch (RuntimeException e) {
                if (!isInvalidGrant(e)) {
                    throw e;
                }
                log.warn("{} refused the refresh for connection {}: marking the grant revoked", provider, connectionId);
                row.setStatus(OAuthConnectionToken.REVOKED);
                row.setUpdatedAt(clock.instant());
                tokens.save(row);
                return Outcome.REVOKED_OUTCOME;
            }
            write(row, next);
            tokens.save(row);
            return new Outcome(next.accessToken());
        });
        if (outcome == null || outcome.revoked()) {
            throw reauthorize(connectionId);
        }
        return outcome.accessToken();
    }

    /** A grant's tokens read out of its row, for use once the row is gone; no provider call is made. */
    public record Held<K>(K kind, String accessToken, String refreshToken, boolean fresh) {

        @Override
        public String toString() {
            return "Held[kind=" + kind + ", fresh=" + fresh + "]";
        }
    }

    /** The connection's active grant of this provider, decrypted; empty when there is none or it is revoked. */
    public Optional<Held<K>> held(UUID connectionId) {
        return tokens.findById(connectionId)
                .filter(row -> provider.equals(row.getProvider()) && !row.revoked())
                .map(row -> new Held<>(
                        kindParser.apply(row.getGrantKind()),
                        decrypt(row.getAccessToken(), row),
                        decrypt(row.getRefreshToken(), row),
                        fresh(row)));
    }

    /** A usable access token for held tokens, refreshing when stale without storing the answer. */
    public String accessToken(Held<K> held) {
        return held.fresh()
                ? held.accessToken()
                : refreshWith(held.kind(), held.refreshToken()).accessToken();
    }

    /** Stores a fresh grant from a sign-in, replacing any earlier one and clearing a revocation. */
    public OAuthConnectionToken store(
            UUID connectionId, K kind, OAuthTokens granted, String accountId, String userId, String timeZone) {
        OAuthConnectionToken row = tokens.findById(connectionId).orElseGet(OAuthConnectionToken::new);
        row.setConnectionId(connectionId);
        row.setProvider(provider);
        row.setGrantKind(kind.wireName());
        row.setExternalAccountId(accountId);
        row.setExternalUserId(userId);
        row.setTimeZone(timeZone == null || timeZone.length() > 64 ? null : timeZone);
        row.setStatus(OAuthConnectionToken.ACTIVE);
        write(row, granted);
        return tokens.save(row);
    }

    private void write(OAuthConnectionToken row, OAuthTokens granted) {
        // A refresh may answer no refresh token, which keeps the one the row holds; it is read under
        // the row's old salt before the new one replaces it.
        String refresh = granted.refreshToken() != null
                ? granted.refreshToken()
                : row.getRefreshToken() == null ? null : decrypt(row.getRefreshToken(), row);
        if (refresh == null) {
            throw new IllegalStateException("A " + provider + " grant without a refresh token");
        }
        // A new salt per write: the access token rotates on every refresh anyway.
        String salt = encryptor.createSalt();
        row.setSalt(salt);
        row.setAccessToken(encryptor.encrypt(granted.accessToken(), salt));
        row.setRefreshToken(encryptor.encrypt(refresh, salt));
        Instant now = clock.instant();
        row.setExpiresAt(now.plusSeconds(Math.max(granted.expiresInSeconds(), 0)));
        row.setUpdatedAt(now);
    }

    private boolean fresh(OAuthConnectionToken row) {
        return row.getExpiresAt() != null
                && row.getExpiresAt().isAfter(clock.instant().plus(EARLY));
    }

    private String decrypt(String value, OAuthConnectionToken row) {
        return encryptor.decrypt(value, row.getSalt());
    }

    private record Outcome(String accessToken) {
        static final Outcome REVOKED_OUTCOME = new Outcome(null);

        boolean revoked() {
            return accessToken == null;
        }
    }
}
