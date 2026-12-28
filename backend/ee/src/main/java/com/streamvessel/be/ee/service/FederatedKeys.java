package com.streamvessel.be.ee.service;

import com.streamvessel.be.ee.ConditionalOnEnterprise;
import com.streamvessel.be.ee.provider.federation.WebIdentityTokenSource;
import com.streamvessel.be.ee.provider.signer.TokenPurpose;
import com.streamvessel.be.provider.federation.FederatedKeysUnavailableException;
import com.streamvessel.be.provider.federation.NoFederatedKeysException;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.service.FederatedKeySource;
import com.streamvessel.be.service.RenewingSession;
import com.streamvessel.be.service.S3ClientProvider.ConnectionCredentials;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.stereotype.Component;
import org.springframework.web.context.request.RequestContextHolder;
import software.amazon.awssdk.auth.credentials.AwsCredentials;

/**
 * Each user's keys for their federated connection, traded for them alone and cached for them
 * alone. Nothing here is shared between users: one cached session per user, issuer and endpoint.
 * See "Federated keys" in ee/docs/design-notes/federated-connections.md.
 */
@Slf4j
@Component
@ConditionalOnEnterprise
public class FederatedKeys implements FederatedKeySource {

    /**
     * Renewed with this long left of {@link TradedKeys#KEY_LIFETIME}: keys are traded again
     * after five minutes of use, and a link signed with them lasts at least ten.
     */
    static final Duration RENEWAL_WINDOW = Duration.ofMinutes(10);

    /** A session nobody asked for in this long is dropped when the next one is added. */
    static final Duration IDLE = Duration.ofHours(1);

    /** Whose keys, from which STS. The endpoint is part of it, so keys never cross a move. */
    record FederatedUser(long userId, String issuer, String endpoint) {}

    private final ObjectProvider<WebIdentityTokenSource> tokenSources;
    private final TradedKeys tradedKeys;
    private final Clock clock;
    private final Map<FederatedUser, UserSession> sessions = new ConcurrentHashMap<>();

    public FederatedKeys(ObjectProvider<WebIdentityTokenSource> tokenSources, TradedKeys tradedKeys, Clock clock) {
        this.tokenSources = tokenSources;
        this.tradedKeys = tradedKeys;
        this.clock = clock;
    }

    /**
     * The owner's keys for a federated connection. Lazy: the first signature trades, so a refusal
     * surfaces from the storage call, as any storage failure does.
     *
     * @throws FederatedKeysUnavailableException when this install has no token source
     */
    @Override
    public ConnectionCredentials keysFor(S3ConnectionEntity connection) {
        if (!connection.isFederated()) {
            throw new IllegalArgumentException("Connection " + connection.getId() + " is not federated");
        }
        if (tokenSources.getIfAvailable() == null) {
            throw new FederatedKeysUnavailableException(connection.getId());
        }
        FederatedUser user = userOf(connection);
        return new ConnectionCredentials(
                () -> sessionOf(user).keys.forRequest(), () -> sessionOf(user).forLink(), () -> {});
    }

    /**
     * Drops {@code refused}, keys the storage answered {@code ExpiredToken} to, so the next request
     * trades again. Keys already replaced are left alone, so a burst of such answers trades once.
     */
    @Override
    public void dropRefused(S3ConnectionEntity connection, AwsCredentials refused) {
        UserSession session = sessions.get(userOf(connection));
        if (session != null) {
            session.keys.drop(refused);
        }
    }

    private static FederatedUser userOf(S3ConnectionEntity connection) {
        return new FederatedUser(
                connection.getUserId(), connection.getIdentityIssuer(), connection.getServiceEndpoint());
    }

    /**
     * Drops every key cached for the user in this process: logout, the console session's end, a
     * console sign-in as someone else, and Tomcat's session end ({@link FederatedKeysSessionListener})
     * call it; turning background access off and deleting the user must too. The worker is another
     * process with its own cache.
     */
    @Override
    public void forget(long userId) {
        sessions.keySet().removeIf(user -> user.userId() == userId);
    }

    /** Whether this process holds a session for the user. */
    public boolean holdsKeysFor(long userId) {
        return sessions.keySet().stream().anyMatch(user -> user.userId() == userId);
    }

    private UserSession sessionOf(FederatedUser user) {
        UserSession session = sessions.get(user);
        if (session == null) {
            dropIdleSessions();
            session = sessions.computeIfAbsent(user, UserSession::new);
        }
        session.asked(clock.instant(), RequestContextHolder.getRequestAttributes() != null);
        return session;
    }

    private void dropIdleSessions() {
        Instant cutOff = clock.instant().minus(IDLE);
        sessions.values().removeIf(session -> session.lastAsked.isBefore(cutOff));
    }

    /**
     * One user's renewing keys. A trade refused because of who the user is drops the session, so the
     * next request trades again at once and is refused, instead of using the old keys to their end.
     */
    private final class UserSession {

        private final FederatedUser user;
        private final RenewingSession keys;
        /** Set when created, so the idle sweep never takes a session before its first use. */
        private volatile Instant lastAsked = clock.instant();

        /** Why the user may no longer have keys; once set, no link is signed with the old ones. */
        private volatile NoFederatedKeysException revoked;

        /** Whether a user's request, not a background job, last asked for keys: the token's purpose. */
        private volatile boolean askedByRequest;

        UserSession(FederatedUser user) {
            this.user = user;
            this.keys = tradedKeys.session(
                    TradedKeys.userGrant(user.endpoint(), user.userId()), this::token, RENEWAL_WINDOW, this::refused);
        }

        /**
         * {@link RenewingSession#forLink} falls back on the current keys when a renewal fails, which
         * must not hold when the failure is about who the user is.
         */
        AwsCredentials forLink() {
            AwsCredentials link = keys.forLink();
            NoFederatedKeysException refusal = revoked;
            if (refusal != null) {
                throw refusal;
            }
            return link;
        }

        void asked(Instant at, boolean byRequest) {
            lastAsked = at;
            askedByRequest = byRequest;
        }

        private String token() {
            TokenPurpose purpose = askedByRequest ? TokenPurpose.USER_REQUEST : TokenPurpose.BACKGROUND_JOB;
            return tokenSources.getObject().tokenFor(user.userId(), user.issuer(), purpose);
        }

        private RuntimeException refused(RuntimeException refusal) {
            if (refusal instanceof NoFederatedKeysException noKeys) {
                revoked = noKeys;
                sessions.remove(user, this);
                log.info("Dropped the cached keys of user {}: {}", user.userId(), refusal.getMessage());
            }
            return refusal;
        }
    }
}
