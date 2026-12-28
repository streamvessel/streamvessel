package com.streamvessel.be.recording.oauth;

import com.streamvessel.be.controller.dto.settings.S3ConnectionDto;
import com.streamvessel.be.recording.archive.ArchiveRuleRepository;
import com.streamvessel.be.recording.dto.AuthorizeResponse;
import com.streamvessel.be.recording.token.OAuthConnectionToken;
import com.streamvessel.be.recording.token.OAuthConnectionTokenRepository;
import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.service.account.ConnectionGrant;
import com.streamvessel.be.service.account.S3ConnectionService;
import com.streamvessel.be.util.Base64Url;
import com.streamvessel.be.util.Sha256;
import java.security.SecureRandom;
import java.time.Clock;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.util.UriComponentsBuilder;

/**
 * Connects one provider's account: makes the authorize URL with a sealed state and PKCE, and
 * completes the sign-in the client brings back. The redirect lands on the client and the code
 * exchange happens here, only for the user who started it, so nobody can link their account to
 * someone else's. Each provider subclasses it with its settings and its calls.
 */
public abstract class OAuthConnectService<K extends GrantKind> {

    public static final Duration STATE_LIFETIME = Duration.ofMinutes(10);
    private static final int MAX_NAME = 255;

    private final String provider;
    private final Connector connector;
    private final OAuthStateSealer<K> sealer;
    private final OAuthTokenService<K> tokenService;
    private final OAuthConnectionTokenRepository tokens;
    private final S3ConnectionService connections;
    private final ArchiveRuleRepository rules;
    private final TransactionTemplate transactions;
    private final Clock clock;
    private final SecureRandom random = new SecureRandom();

    /** {@code provider} is the name users read, e.g. {@code Zoom}. */
    protected OAuthConnectService(
            String provider,
            Connector connector,
            OAuthStateSealer<K> sealer,
            OAuthTokenService<K> tokenService,
            OAuthConnectionTokenRepository tokens,
            S3ConnectionService connections,
            ArchiveRuleRepository rules,
            PlatformTransactionManager transactionManager,
            Clock clock) {
        this.provider = provider;
        this.connector = connector;
        this.sealer = sealer;
        this.tokenService = tokenService;
        this.tokens = tokens;
        this.connections = connections;
        this.rules = rules;
        this.transactions = new TransactionTemplate(transactionManager);
        this.clock = clock;
    }

    /** Who signed in, as the provider names them. */
    public record SignedInAccount(String userId, String accountId, String email, String timeZone) {}

    /** Whether this server can sign anyone in to the provider. */
    protected abstract boolean configured();

    /** Whether it can for this kind too. */
    protected abstract boolean configured(K kind);

    protected abstract Optional<K> parseKind(String name);

    protected abstract boolean allowsRedirect(String redirectUri);

    /** The caller's own connection of this provider: 404 when missing, 400 when another provider's. */
    protected abstract S3ConnectionEntity requireOwn(Long userId, UUID connectionId);

    protected abstract String authorizeUrl();

    protected abstract String clientId(K kind);

    /** The scopes the sign-in asks for, or empty when the provider's app fixes them. */
    protected abstract Optional<String> scopes(K kind);

    protected abstract OAuthTokens exchange(K kind, String code, String redirectUri, String codeVerifier);

    /** Whether the token endpoint refused the code itself, which only a new sign-in fixes. */
    protected abstract boolean isInvalidGrant(RuntimeException failure);

    protected abstract SignedInAccount signedInAccount(OAuthTokens granted);

    /** Runs once the connection is saved, outside its transaction. */
    protected void connected(UUID connectionId, K kind, OAuthTokens granted) {}

    public AuthorizeResponse authorize(Long userId, String kindName, String redirectUri, UUID connectionId) {
        requireConfigured();
        K kind = parseKind(kindName).orElseThrow(() -> badRequest("Unknown " + provider + " kind"));
        requireConfigured(kind);
        if (!allowsRedirect(redirectUri)) {
            throw badRequest("That redirect URI is not allowed");
        }
        if (connectionId != null) {
            S3ConnectionEntity connection = requireOwn(userId, connectionId);
            tokens.findById(connection.getId())
                    .filter(row -> !kind.wireName().equals(row.getGrantKind()))
                    .ifPresent(row -> {
                        throw badRequest("Reconnect with the kind the connection was made with");
                    });
        }

        byte[] bytes = new byte[32];
        random.nextBytes(bytes);
        String verifier = Base64Url.encode(bytes);
        String state = sealer.seal(new OAuthState<>(
                userId,
                kind,
                verifier,
                redirectUri,
                connectionId,
                clock.instant().plus(STATE_LIFETIME)));
        return new AuthorizeResponse(signInUrl(kind, redirectUri, state, verifier), state);
    }

    private String signInUrl(K kind, String redirectUri, String state, String verifier) {
        Optional<String> scopes = scopes(kind);
        return UriComponentsBuilder.fromUriString(authorizeUrl())
                .queryParam("response_type", "code")
                .queryParam("client_id", "{client}")
                .queryParam("redirect_uri", "{redirect}")
                .queryParamIfPresent("scope", scopes.map(any -> "{scope}"))
                .queryParam("state", "{state}")
                .queryParam("code_challenge", "{challenge}")
                .queryParam("code_challenge_method", "S256")
                .encode()
                .buildAndExpand(Map.of(
                        "client", clientId(kind),
                        "redirect", redirectUri,
                        "scope", scopes.orElse(""),
                        "state", state,
                        "challenge", Base64Url.encode(Sha256.bytes(verifier))))
                .toUriString();
    }

    /**
     * Exchanges the code and saves the connection with its tokens: a new row, or the reconnected one
     * the state names. The provider's calls run before any transaction; only the writes share one.
     */
    public S3ConnectionDto complete(Long userId, String code, String sealedState, String connectionName) {
        requireConfigured();
        OAuthState<K> state = sealer.open(sealedState, userId);
        requireConfigured(state.kind());
        S3ConnectionEntity reconnecting =
                state.connectionId() == null ? null : requireOwn(userId, state.connectionId());

        OAuthTokens granted;
        try {
            granted = exchange(state.kind(), code, state.redirectUri(), state.codeVerifier());
        } catch (RuntimeException e) {
            if (!isInvalidGrant(e)) {
                throw e;
            }
            throw badRequest(provider + " did not accept the sign-in; start it again");
        }
        SignedInAccount account = signedInAccount(granted);
        if (account.userId() == null) {
            throw new ResponseStatusException(HttpStatus.BAD_GATEWAY, provider + " did not say who signed in");
        }
        if (reconnecting != null) {
            String before = tokens.findById(reconnecting.getId())
                    .map(OAuthConnectionToken::getExternalUserId)
                    .orElse(null);
            if (before != null && !Objects.equals(before, account.userId())) {
                throw badRequest("Sign in as the " + provider + " user this connection belongs to");
            }
        }

        S3ConnectionEntity saved = transactions.execute(status -> {
            S3ConnectionEntity connection = reconnecting == null
                    ? connections.createOAuthConnection(
                            userId, connector, name(connectionName, account.email()), account.email())
                    : connections.updateAccount(userId, reconnecting.getId(), account.email());
            tokenService.store(
                    connection.getId(),
                    state.kind(),
                    granted,
                    account.accountId(),
                    account.userId(),
                    account.timeZone());
            // A rule paused by a revoked grant resumes now rather than at its next interval.
            rules.dueNow(List.of(connection.getId()), clock.instant());
            return connection;
        });
        connected(saved.getId(), state.kind(), granted);
        return S3ConnectionDto.fromEntityToDto(saved)
                .withGrant(new ConnectionGrant(state.kind().wireName(), OAuthConnectionToken.ACTIVE));
    }

    /** 404 when this server cannot sign in to the provider at all; the routes then do not exist. */
    public void requireConfigured() {
        if (!configured()) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        }
    }

    private void requireConfigured(K kind) {
        tokenService.requireOffered(kind);
        if (!configured(kind)) {
            throw badRequest("This server has no " + provider + " app of that kind");
        }
    }

    private String name(String requested, String email) {
        String name = requested == null || requested.isBlank()
                ? provider + (email == null ? "" : " (" + email + ")")
                : requested.strip();
        return name.length() > MAX_NAME ? name.substring(0, MAX_NAME) : name;
    }

    private static ResponseStatusException badRequest(String reason) {
        return new ResponseStatusException(HttpStatus.BAD_REQUEST, reason);
    }
}
