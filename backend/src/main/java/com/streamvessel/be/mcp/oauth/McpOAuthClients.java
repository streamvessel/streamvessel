package com.streamvessel.be.mcp.oauth;

import com.streamvessel.be.mcp.token.FilePermission;
import com.streamvessel.be.mcp.token.McpScope;
import com.streamvessel.be.security.SafeRedirect;
import com.streamvessel.be.security.outbound.GuardedHttps;
import com.streamvessel.be.util.LogThrottle;
import com.streamvessel.be.util.Sha256;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicReference;
import java.util.stream.Stream;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.slf4j.event.Level;
import org.springframework.dao.DataAccessException;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.security.oauth2.core.AuthorizationGrantType;
import org.springframework.security.oauth2.core.ClientAuthenticationMethod;
import org.springframework.security.oauth2.server.authorization.OAuth2ClientRegistration;
import org.springframework.security.oauth2.server.authorization.client.RegisteredClient;
import org.springframework.security.oauth2.server.authorization.client.RegisteredClientRepository;
import org.springframework.security.oauth2.server.authorization.converter.OAuth2ClientRegistrationRegisteredClientConverter;
import org.springframework.security.oauth2.server.authorization.settings.ClientSettings;
import org.springframework.security.oauth2.server.authorization.settings.TokenSettings;

/**
 * Registered clients, and the one definition of what a client is allowed to be.
 *
 * {@link #shape} is applied twice: to the framework's conversion of a DCR request, so the
 * registration response tells the client the truth, and to every row read back, so nothing a
 * registrant sent survives into what the authorization server enforces. The framework's own
 * converter copies requested scopes into the client; overwriting them here is the only reason the
 * framework's DCR scope check can be left out (see the design note).
 *
 * A client id that is an HTTPS URL is a Client ID Metadata Document ({@link ClientMetadataDocuments})
 * rather than a registration. Its row is a cache of the document, refetched once it is a day old,
 * so the authorization rows keep referring to a client row the same way for both kinds.
 */
@Slf4j
@RequiredArgsConstructor
class McpOAuthClients implements RegisteredClientRepository {

    /**
     * What both metadata documents advertise: the shorthands, so Claude's Connectors Directory, which
     * asks for whatever is advertised, signs in as it did before the file scopes, and the two history
     * scopes, which no shorthand holds, so it can ask for them at all. The consent page offers those
     * two unticked: asking for them is a ceiling, never a grant.
     */
    static final List<String> ADVERTISED_SCOPES = Stream.concat(
                    Stream.of(McpScope.values()).map(McpScope::oauthScope),
                    Stream.of(FilePermission.HISTORY, FilePermission.PURGE_HISTORY)
                            .map(FilePermission::oauthScope))
            .toList();

    /** What every client may ask for: the shorthands, then one scope per file permission. */
    static final List<String> SCOPES = Stream.concat(
                    ADVERTISED_SCOPES.stream(),
                    Stream.of(FilePermission.values()).map(FilePermission::oauthScope))
            .distinct()
            .toList();

    static final int MAX_NAME_LENGTH = 100;
    private static final String UNNAMED = "Unnamed client";
    private static final Duration UNUSED_CLIENT_TTL = Duration.ofHours(24);
    private static final Duration ABANDONED_AUTHORIZATION_TTL = Duration.ofHours(1);
    private static final int PURGE_BATCH_SIZE = 200;
    private static final Duration PURGE_INTERVAL = Duration.ofMinutes(5);
    /** How long a fetched document is used before it is fetched again. */
    static final Duration DOCUMENT_FRESH_FOR = Duration.ofHours(24);
    /** How long a failed fetch is remembered, so a broken or hostile URL is not fetched per request. */
    static final Duration FAILED_FETCH_REMEMBERED_FOR = Duration.ofMinutes(1);

    private static final int MAX_REMEMBERED_FAILURES = 1000;

    private static final ClientSettings CLIENT_SETTINGS = ClientSettings.builder()
            .requireProofKey(true)
            .requireAuthorizationConsent(true)
            .build();
    private static final TokenSettings TOKEN_SETTINGS = TokenSettings.builder()
            // The framework's default reuses refresh tokens, which OAuth 2.1 does not allow for a
            // public client.
            .reuseRefreshTokens(false)
            .authorizationCodeTimeToLive(Duration.ofSeconds(60))
            .accessTokenTimeToLive(Duration.ofHours(1))
            // Idle lifetime: each rotation starts it again. The grant's own expiry is the hard end.
            .refreshTokenTimeToLive(Duration.ofDays(30))
            .build();

    private final McpOAuthClientRepository clients;
    private final McpOAuthAuthorizationRepository authorizations;
    private final McpOAuthSpentRefreshRepository spentRefreshTokens;
    private final ClientMetadataDocuments documents;
    private final Clock clock;
    private final AtomicReference<Instant> lastPurge = new AtomicReference<>();
    /** When each recently failed URL may be fetched again; only valid client ids, so each key is short. */
    private final Map<String, Instant> failedFetches = new ConcurrentHashMap<>();
    // Any caller can name a new URL, so the per-URL memory above does not bound these lines.
    private final LogThrottle refusedLog = new LogThrottle(Duration.ofMinutes(1));
    private final LogThrottle notFetchedLog = new LogThrottle(Duration.ofMinutes(1));

    /** Called only by DCR, which is also where the tables grow, so it is where they are trimmed. */
    @Override
    public void save(RegisteredClient client) {
        McpOAuthClient row = new McpOAuthClient();
        row.setId(client.getId());
        row.setClientId(client.getClientId());
        row.setClientName(client.getClientName());
        row.setRedirectUris(String.join("\n", client.getRedirectUris()));
        row.setCreatedAt(clock.instant());
        clients.save(row);
        purge();
    }

    @Override
    public RegisteredClient findById(String id) {
        return clients.findById(id).map(McpOAuthClients::toRegisteredClient).orElse(null);
    }

    @Override
    public RegisteredClient findByClientId(String clientId) {
        if (ClientMetadataDocuments.isDocumentUrl(clientId)) {
            return fromDocument(clientId);
        }
        return clients.findByClientId(clientId)
                .map(McpOAuthClients::toRegisteredClient)
                .orElse(null);
    }

    /**
     * The client a metadata document describes: the stored row while it is fresh, otherwise the
     * document fetched again. A document that cannot be fetched leaves a stored row in use, since it
     * was valid when it was fetched and a host's outage should not disconnect every user of the
     * client; one that is fetched and refused removes it, since its publisher changed it.
     *
     * Every caller of this reaches the fetch, the token endpoint included, so the guarded fetch's
     * limits are what bound a client id chosen by anyone.
     */
    private RegisteredClient fromDocument(String clientId) {
        Instant now = clock.instant();
        // Before anything else touches it: an id of any length reaches here unauthenticated, and only
        // a valid one may become a lookup or a key in the failure memory.
        try {
            ClientMetadataDocuments.requireClientIdUrl(clientId);
        } catch (ClientMetadataDocuments.Invalid e) {
            refusedLog.log(
                    log,
                    now,
                    Level.INFO,
                    "MCP client id {} refused: {}",
                    SafeRedirect.forLog(clientId),
                    e.getMessage());
            return null;
        }
        // CIMD clients never register, and registration is where the tables were trimmed.
        purge();
        McpOAuthClient stored = clients.findByClientId(clientId).orElse(null);
        if (stored != null && now.isBefore(stored.getMetadataFetchedAt().plus(DOCUMENT_FRESH_FOR))) {
            return toRegisteredClient(stored);
        }
        RegisteredClient copy = stored == null ? null : toRegisteredClient(stored);
        // A refused document deleted its row, so the copy is null for those too.
        Instant retryAt = failedFetches.get(clientId);
        if (retryAt != null && now.isBefore(retryAt)) {
            return copy;
        }
        ClientMetadataDocuments.Document document;
        try {
            document = documents.resolve(clientId);
        } catch (ClientMetadataDocuments.Invalid e) {
            refusedLog.log(
                    log,
                    now,
                    Level.INFO,
                    "MCP client metadata document {} refused: {}",
                    SafeRedirect.forLog(clientId),
                    e.getMessage());
            rememberFailure(clientId, now);
            // Superseded, so it must not come back as the copy a later outage falls back to. By the id
            // the URL determines, not the row read before the fetch: a lookup racing this one may have
            // stored a copy since.
            clients.deleteById(rowIdOf(clientId));
            return null;
        } catch (GuardedHttps.Busy e) {
            // Our own limit, not the URL's doing: nothing to remember against it.
            notFetchedLog.log(
                    log,
                    now,
                    Level.INFO,
                    "MCP client metadata document {} not fetched: {}",
                    SafeRedirect.forLog(clientId),
                    e.getMessage());
            return copy;
        } catch (GuardedHttps.Refused e) {
            notFetchedLog.log(
                    log,
                    now,
                    Level.INFO,
                    "MCP client metadata document {} not fetched: {}{}",
                    SafeRedirect.forLog(clientId),
                    e.getMessage(),
                    copy != null ? "; using the copy fetched before" : "");
            rememberFailure(clientId, now);
            return copy;
        }
        failedFetches.remove(clientId);
        return toRegisteredClient(store(clientId, document, stored, now));
    }

    private void rememberFailure(String clientId, Instant now) {
        if (failedFetches.size() >= MAX_REMEMBERED_FAILURES) {
            // A flood of distinct URLs: forgetting them all is cheaper than ordering them.
            failedFetches.clear();
        }
        failedFetches.put(clientId, now.plus(FAILED_FETCH_REMEMBERED_FOR));
    }

    /**
     * The row id is derived from the URL, so two first fetches racing write the same row rather
     * than two, and the loser of a racing insert reads the winner's.
     */
    private McpOAuthClient store(
            String clientId, ClientMetadataDocuments.Document document, McpOAuthClient stored, Instant now) {
        McpOAuthClient row = stored;
        if (row == null) {
            row = new McpOAuthClient();
            row.setId(rowIdOf(clientId));
            row.setClientId(clientId);
            row.setCreatedAt(now);
        }
        row.setClientName(document.clientName());
        row.setRedirectUris(String.join("\n", document.redirectUris()));
        row.setMetadataFetchedAt(now);
        try {
            return clients.save(row);
        } catch (DataIntegrityViolationException e) {
            return clients.findByClientId(clientId).orElseThrow(() -> e);
        }
    }

    /** A metadata document's row id, the same for every lookup of the URL, so racing writes meet. */
    private static String rowIdOf(String clientId) {
        return Sha256.hex(clientId);
    }

    /** The DCR converter: the framework's conversion, then {@link #shape}. */
    static RegisteredClient fromRegistration(OAuth2ClientRegistration registration) {
        RegisteredClient converted = new OAuth2ClientRegistrationRegisteredClientConverter().convert(registration);
        return shape(RegisteredClient.from(converted).clientName(displayName(converted.getClientName())));
    }

    private static RegisteredClient toRegisteredClient(McpOAuthClient row) {
        return shape(RegisteredClient.withId(row.getId())
                .clientId(row.getClientId())
                .clientIdIssuedAt(row.getCreatedAt())
                .clientName(row.getClientName())
                .redirectUris(
                        uris -> uris.addAll(Arrays.asList(row.getRedirectUris().split("\n")))));
    }

    /** Public client, our scopes, the two grants, refresh tokens that rotate. */
    static RegisteredClient shape(RegisteredClient.Builder builder) {
        return builder.clientSecret(null)
                .clientSecretExpiresAt(null)
                .clientAuthenticationMethods(methods -> {
                    methods.clear();
                    methods.add(ClientAuthenticationMethod.NONE);
                })
                .authorizationGrantTypes(grants -> {
                    grants.clear();
                    grants.add(AuthorizationGrantType.AUTHORIZATION_CODE);
                    grants.add(AuthorizationGrantType.REFRESH_TOKEN);
                })
                .scopes(scopes -> {
                    scopes.clear();
                    scopes.addAll(SCOPES);
                })
                .clientSettings(CLIENT_SETTINGS)
                .tokenSettings(TOKEN_SETTINGS)
                .build();
    }

    /** Shown on the consent screen, and self-declared by whoever registered, so kept plain and short. */
    static String displayName(String requested) {
        if (requested == null) {
            return UNNAMED;
        }
        String plain = requested.replaceAll("\\p{Cntrl}", "").strip();
        if (plain.isEmpty()) {
            return UNNAMED;
        }
        return plain.length() <= MAX_NAME_LENGTH ? plain : plain.substring(0, MAX_NAME_LENGTH);
    }

    /**
     * At most once per {@link #PURGE_INTERVAL}: registration and the authorize endpoint are open and
     * unthrottled, and each purge is several transactions whose cost grows with the number of live
     * connections.
     */
    private void purge() {
        Instant now = clock.instant();
        Instant last = lastPurge.get();
        if ((last != null && now.isBefore(last.plus(PURGE_INTERVAL))) || !lastPurge.compareAndSet(last, now)) {
            return;
        }
        try {
            authorizations.deleteAbandonedBefore(now.minus(ABANDONED_AUTHORIZATION_TTL), PURGE_BATCH_SIZE);
            authorizations.deleteExpired(now, PURGE_BATCH_SIZE);
            spentRefreshTokens.deleteExpired(now, PURGE_BATCH_SIZE);
            clients.deleteUnusedBefore(now.minus(UNUSED_CLIENT_TTL), PURGE_BATCH_SIZE);
        } catch (DataAccessException e) {
            // Housekeeping, not this registration: the client is already saved.
            log.warn("MCP OAuth purge failed, continuing without it", e);
        }
    }
}
