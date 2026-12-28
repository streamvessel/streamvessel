package com.streamvessel.be.mcp.oauth;

import com.streamvessel.be.mcp.token.FilePermissions;
import com.streamvessel.be.mcp.token.McpAccessTokenRepository;
import com.streamvessel.be.mcp.token.McpAutomationPermission;
import com.streamvessel.be.mcp.token.McpTokenScope;
import com.streamvessel.be.mcp.token.McpTokenService;
import com.streamvessel.be.mcp.token.dto.McpTokenScopeDto;
import com.streamvessel.be.util.Sha256;
import java.security.Principal;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Arrays;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import java.util.function.Consumer;
import java.util.function.Function;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import lombok.RequiredArgsConstructor;
import org.springframework.orm.ObjectOptimisticLockingFailureException;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.oauth2.core.AuthorizationGrantType;
import org.springframework.security.oauth2.core.OAuth2AccessToken;
import org.springframework.security.oauth2.core.OAuth2AuthenticationException;
import org.springframework.security.oauth2.core.OAuth2Error;
import org.springframework.security.oauth2.core.OAuth2ErrorCodes;
import org.springframework.security.oauth2.core.OAuth2RefreshToken;
import org.springframework.security.oauth2.core.OAuth2Token;
import org.springframework.security.oauth2.core.endpoint.OAuth2AuthorizationRequest;
import org.springframework.security.oauth2.core.endpoint.OAuth2ParameterNames;
import org.springframework.security.oauth2.server.authorization.OAuth2Authorization;
import org.springframework.security.oauth2.server.authorization.OAuth2AuthorizationCode;
import org.springframework.security.oauth2.server.authorization.OAuth2AuthorizationService;
import org.springframework.security.oauth2.server.authorization.OAuth2TokenType;
import org.springframework.security.oauth2.server.authorization.authentication.OAuth2AuthorizationCodeRequestAuthenticationException;
import org.springframework.security.oauth2.server.authorization.client.RegisteredClient;
import org.springframework.security.oauth2.server.authorization.client.RegisteredClientRepository;
import tools.jackson.core.JacksonException;
import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.json.JsonMapper;

/**
 * The authorization store, keeping only hashes of the consent state, codes and tokens.
 *
 * When a lookup matches, the authorization is rebuilt with the presented value in the matching slot
 * and a {@code sha256:<hash>} placeholder in every other slot; {@link #save} recognises a
 * placeholder and keeps the stored hash. That holds because the framework reads a token value back
 * out of an authorization only when it looked it up by that same value. A lookup never accepts a
 * placeholder: every value it is given came from a request, so it is always hashed.
 *
 * It is also where refresh policy lives, being the one place that sees every lookup: the retry
 * window, reuse detection, and the grant row that makes a connection the same principal as a
 * personal MCP token. See docs/design-notes/mcp-oauth.md.
 *
 * Not {@code @Transactional}: each repository call commits on its own, so a lost race surfaces as
 * the optimistic-lock failure {@link #save} turns into {@code invalid_grant}, not at a commit outside
 * it.
 */
@RequiredArgsConstructor
class HashingAuthorizationService implements OAuth2AuthorizationService {

    static final String PLACEHOLDER = "sha256:";
    /** The row version an authorization was rebuilt from, so a save can tell it is stale. */
    static final String VERSION_ATTRIBUTE = HashingAuthorizationService.class.getName() + ".version";
    /** Marks an authorization rebuilt from a spent refresh token presented inside the retry window. */
    static final String RETRY_ATTRIBUTE = HashingAuthorizationService.class.getName() + ".retry";
    /**
     * The consent screen's choices, carried on the authorization from the lookup by state to the
     * save that follows it, so consent writes the row once, through {@link #save}.
     */
    private static final String CONSENT_ATTRIBUTE = HashingAuthorizationService.class.getName() + ".consent";

    static final Duration REFRESH_RETRY_GRACE = Duration.ofMinutes(2);
    private static final JsonMapper JSON = JsonMapper.builder().build();

    private enum Slot {
        STATE(McpOAuthAuthorization::getStateHash, new OAuth2TokenType(OAuth2ParameterNames.STATE)),
        CODE(McpOAuthAuthorization::getCodeHash, new OAuth2TokenType(OAuth2ParameterNames.CODE)),
        ACCESS(McpOAuthAuthorization::getAccessHash, OAuth2TokenType.ACCESS_TOKEN),
        REFRESH(McpOAuthAuthorization::getRefreshHash, OAuth2TokenType.REFRESH_TOKEN),
        PREVIOUS_REFRESH(McpOAuthAuthorization::getPreviousRefreshHash, OAuth2TokenType.REFRESH_TOKEN);

        private final Function<McpOAuthAuthorization, String> hash;
        private final OAuth2TokenType type;

        Slot(Function<McpOAuthAuthorization, String> hash, OAuth2TokenType type) {
            this.hash = hash;
            this.type = type;
        }

        static Slot holding(McpOAuthAuthorization row, String hash) {
            return Stream.of(values())
                    .filter(slot -> hash.equals(slot.hash.apply(row)))
                    .findFirst()
                    .orElseThrow();
        }

        boolean answers(OAuth2TokenType asked) {
            return asked == null || type.equals(asked);
        }
    }

    private final RegisteredClientRepository clients;
    private final McpOAuthAuthorizationRepository rows;
    private final McpOAuthSpentRefreshRepository spentRefreshTokens;
    private final McpTokenService tokens;
    private final McpAccessTokenRepository grants;
    private final Clock clock;

    /** Mutable, so the consent step can fill in what the authorization it was handed carries. */
    private static final class ConsentChoice {
        private Long userId;
        private Instant grantExpiresAt;
        private String connectionScopes;
        private McpAutomationPermission automations;
    }

    /**
     * What the user chose on the consent screen beyond the scope the framework models: who approved,
     * until when, where the connection may operate, and what it may do with automations. The file
     * permissions are what the consented scopes name, which the authorization already holds.
     *
     * @param connectionScopes already checked; empty for the whole account
     * @param automations      independent of the file permissions, as on a minted token
     */
    static void recordConsent(
            OAuth2Authorization authorization,
            Long userId,
            Instant grantExpiresAt,
            List<McpTokenScope> connectionScopes,
            McpAutomationPermission automations) {
        ConsentChoice choice = authorization.getAttribute(CONSENT_ATTRIBUTE);
        if (choice == null) {
            throw refusal(OAuth2ErrorCodes.INVALID_REQUEST);
        }
        choice.userId = userId;
        choice.grantExpiresAt = grantExpiresAt;
        choice.automations = automations;
        choice.connectionScopes = connectionScopes.isEmpty()
                ? null
                : JSON.writeValueAsString(
                        connectionScopes.stream().map(McpTokenScopeDto::from).toList());
    }

    // ----- save / remove -----

    @Override
    public void save(OAuth2Authorization authorization) {
        Instant now = clock.instant();
        Long readVersion = authorization.getAttribute(VERSION_ATTRIBUTE);
        McpOAuthAuthorization row = rows.findById(authorization.getId()).orElse(null);
        if (row == null) {
            if (readVersion != null) {
                // Read from a row that has since gone: its grant was revoked mid-request.
                throw refusal(OAuth2ErrorCodes.INVALID_GRANT);
            }
            row = new McpOAuthAuthorization();
            row.setId(authorization.getId());
            row.setCreatedAt(now);
        }
        // Saved against a row that has moved on since this authorization was read: another request
        // with the same state, code or refresh token got there first, and its outcome stands.
        if (readVersion != null && !readVersion.equals(row.getVersion())) {
            throw refusal(OAuth2ErrorCodes.INVALID_GRANT);
        }
        boolean retry = Boolean.TRUE.equals(authorization.getAttribute(RETRY_ATTRIBUTE));
        String oldAccess = row.getAccessHash();
        Instant oldAccessExpiry = row.getAccessExpiresAt();
        String oldRefresh = row.getRefreshHash();
        Instant oldRefreshExpiry = row.getRefreshExpiresAt();

        row.setRegisteredClientId(authorization.getRegisteredClientId());
        row.setPrincipalName(authorization.getPrincipalName());
        row.setAuthorizedScopes(String.join(" ", authorization.getAuthorizedScopes()));
        writeRequest(row, authorization.getAttribute(OAuth2AuthorizationRequest.class.getName()));
        String state = authorization.getAttribute(OAuth2ParameterNames.STATE);
        row.setStateHash(state == null ? null : storedHashOf(state));
        write(
                authorization.getToken(OAuth2AuthorizationCode.class),
                row::setCodeHash,
                row::setCodeIssuedAt,
                row::setCodeExpiresAt,
                row::setCodeInvalidated);
        write(
                authorization.getAccessToken(),
                row::setAccessHash,
                row::setAccessIssuedAt,
                row::setAccessExpiresAt,
                row::setAccessInvalidated);
        write(
                authorization.getRefreshToken(),
                row::setRefreshHash,
                row::setRefreshIssuedAt,
                row::setRefreshExpiresAt,
                row::setRefreshInvalidated);
        ConsentChoice choice = authorization.getAttribute(CONSENT_ATTRIBUTE);
        if (choice != null && choice.userId != null) {
            row.setConsentUserId(choice.userId);
            row.setConsentExpiresAt(choice.grantExpiresAt);
            row.setConsentConnectionScopes(choice.connectionScopes);
            row.setConsentAutomations(choice.automations);
        }

        // Access rotated: the old one stays usable until its own expiry, because Claude refreshes up
        // to five minutes early while calls on the old token are still in flight. A retry keeps the
        // previous one instead: that is the token the client still holds, and the one being replaced
        // went out in a response the client never received.
        if (!retry && oldAccess != null && row.getAccessHash() != null && !oldAccess.equals(row.getAccessHash())) {
            row.setPreviousAccessHash(oldAccess);
            row.setPreviousAccessExpiresAt(oldAccessExpiry);
        }
        // Refresh rotated. On a retry the presented token stays the previous one and may not be
        // retried again; the pair it replaces is dropped. Either way the token rotated away from is
        // spent, and presenting it again means a second holder.
        boolean rotated =
                oldRefresh != null && row.getRefreshHash() != null && !oldRefresh.equals(row.getRefreshHash());
        if (rotated) {
            if (retry) {
                row.setPreviousRefreshRetried(true);
            } else {
                row.setPreviousRefreshHash(oldRefresh);
                row.setPreviousRefreshRetried(false);
            }
            row.setPreviousRefreshRotatedAt(now);
        }

        row = saveOrRefuse(row);
        if (rotated) {
            spentRefreshTokens.save(new McpOAuthSpentRefresh(oldRefresh, row.getGrantId(), oldRefreshExpiry));
        }
        // The code has just been exchanged: this is the moment the connection exists. Written after
        // the exchange is saved, so a code redeemed twice at once leaves no grant behind for the
        // redemption that lost, and never for a replay, which only invalidates what was issued.
        if (row.getGrantId() == null
                && row.getAccessHash() != null
                && !row.isAccessInvalidated()
                && row.getConsentUserId() != null) {
            FilePermissions filePermissions = FilePermissions.fromOAuthScopes(split(row.getAuthorizedScopes()))
                    .orElseThrow(() -> refusal(OAuth2ErrorCodes.INVALID_SCOPE));
            // A metadata document refused since the code was issued deletes its client.
            RegisteredClient client = clients.findById(row.getRegisteredClientId());
            if (client == null) {
                throw refusal(OAuth2ErrorCodes.INVALID_GRANT);
            }
            UUID grantId = tokens.createOAuthGrant(
                            row.getConsentUserId(),
                            client.getClientName(),
                            filePermissions,
                            row.getConsentExpiresAt(),
                            consentedScopes(row),
                            Objects.requireNonNullElse(row.getConsentAutomations(), McpAutomationPermission.NONE))
                    .getId();
            row.setGrantId(grantId);
            // The grant's scope rows hold them from here on.
            row.setConsentConnectionScopes(null);
            try {
                saveOrRefuse(row);
            } catch (OAuth2AuthenticationException e) {
                // A replay of the code got in between and invalidated what this exchange issued, so
                // the grant can never be used; revoked rather than left looking like a connection.
                tokens.revokeGrant(grantId);
                throw e;
            }
        }
    }

    private static List<McpTokenScope> consentedScopes(McpOAuthAuthorization row) {
        return row.getConsentConnectionScopes() == null
                ? List.of()
                : readPlaces(row.getConsentConnectionScopes()).stream()
                        .map(McpTokenScopeDto::toUncheckedRow)
                        .toList();
    }

    /**
     * Places in the token API's {@code scopes} shape, as the consent posts and the row keeps them.
     * Unknown fields are ignored, as Spring's mapper ignores them on the token API.
     */
    static List<McpTokenScopeDto> readPlaces(String json) throws JacksonException {
        return JSON.readerForListOf(McpTokenScopeDto.class)
                .without(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES)
                .readValue(json);
    }

    private McpOAuthAuthorization saveOrRefuse(McpOAuthAuthorization row) {
        try {
            return rows.save(row);
        } catch (ObjectOptimisticLockingFailureException e) {
            // Another request got to this authorization first; its outcome stands.
            throw refusal(OAuth2ErrorCodes.INVALID_GRANT);
        }
    }

    /**
     * The one exception type every endpoint that calls this store can answer. The authorize
     * endpoint casts whatever fails to its own subclass, and the token endpoint takes any
     * {@link OAuth2AuthenticationException}. With no request attached, the authorize endpoint shows
     * an error page rather than redirecting.
     */
    private static OAuth2AuthenticationException refusal(String errorCode) {
        return new OAuth2AuthorizationCodeRequestAuthenticationException(new OAuth2Error(errorCode), null);
    }

    @Override
    public void remove(OAuth2Authorization authorization) {
        rows.deleteById(authorization.getId());
    }

    // ----- lookups -----

    @Override
    public OAuth2Authorization findById(String id) {
        return rows.findById(id).map(row -> rebuild(row, null, null)).orElse(null);
    }

    @Override
    public OAuth2Authorization findByToken(String token, OAuth2TokenType tokenType) {
        String hash = Sha256.hex(token);
        McpOAuthAuthorization row = rows.findByAnyHash(hash).orElse(null);
        if (row == null) {
            if (tokenType == null || OAuth2TokenType.REFRESH_TOKEN.equals(tokenType)) {
                // A refresh token rotated away from, presented again: one of its holders is not the
                // client, so the connection ends for both.
                spentRefreshTokens.findById(hash).ifPresent(spent -> tokens.revokeGrant(spent.getGrantId()));
            }
            return null;
        }
        Slot slot = Slot.holding(row, hash);
        if (!slot.answers(tokenType)) {
            return null;
        }
        Instant now = clock.instant();
        if (row.getGrantId() != null
                && !grants.findById(row.getGrantId())
                        .map(grant -> grant.isLiveAt(now))
                        .orElse(false)) {
            return null;
        }
        if (slot == Slot.PREVIOUS_REFRESH) {
            boolean inWindow = now.isBefore(row.getPreviousRefreshRotatedAt().plus(REFRESH_RETRY_GRACE));
            if (!inWindow || row.isPreviousRefreshRetried()) {
                // Spent, and past the one retry the window forgives: reuse, as above.
                tokens.revokeGrant(row.getGrantId());
                return null;
            }
        }
        return rebuild(row, slot, token);
    }

    // ----- rebuild -----

    private OAuth2Authorization rebuild(McpOAuthAuthorization row, Slot presented, String presentedValue) {
        RegisteredClient client = clients.findById(row.getRegisteredClientId());
        if (client == null) {
            return null;
        }
        Function<Slot, String> value = slot -> slot == presented ? presentedValue : PLACEHOLDER + slot.hash.apply(row);
        // A retry inside the window presents the spent token as the live one, so the framework
        // rotates from it exactly as it would have the first time.
        boolean retry = presented == Slot.PREVIOUS_REFRESH;
        OAuth2Authorization.Builder builder = OAuth2Authorization.withRegisteredClient(client)
                .id(row.getId())
                .principalName(row.getPrincipalName())
                .authorizationGrantType(AuthorizationGrantType.AUTHORIZATION_CODE)
                .authorizedScopes(split(row.getAuthorizedScopes()))
                .attribute(VERSION_ATTRIBUTE, row.getVersion());
        if (retry) {
            builder.attribute(RETRY_ATTRIBUTE, Boolean.TRUE);
        }
        if (presented == Slot.STATE) {
            builder.attribute(CONSENT_ATTRIBUTE, new ConsentChoice());
        }
        if (row.getRequestAuthorizationUri() != null) {
            builder.attribute(OAuth2AuthorizationRequest.class.getName(), readRequest(row, client));
        }
        // The framework reads this as the resource owner for every token it mints. A plain
        // authentication carrying the name is all it needs, so no session principal is serialized
        // and none of the app's principal types needs a Jackson allowlist entry.
        builder.attribute(
                Principal.class.getName(),
                UsernamePasswordAuthenticationToken.authenticated(row.getPrincipalName(), null, List.of()));
        if (row.getStateHash() != null) {
            builder.attribute(OAuth2ParameterNames.STATE, value.apply(Slot.STATE));
        }
        if (row.getCodeHash() != null) {
            builder.token(
                    new OAuth2AuthorizationCode(value.apply(Slot.CODE), row.getCodeIssuedAt(), row.getCodeExpiresAt()),
                    invalidated(row.isCodeInvalidated()));
        }
        if (row.getAccessHash() != null) {
            builder.token(
                    new OAuth2AccessToken(
                            OAuth2AccessToken.TokenType.BEARER,
                            value.apply(Slot.ACCESS),
                            row.getAccessIssuedAt(),
                            row.getAccessExpiresAt(),
                            split(row.getAuthorizedScopes())),
                    invalidated(row.isAccessInvalidated()));
        }
        if (row.getRefreshHash() != null) {
            builder.token(
                    new OAuth2RefreshToken(
                            value.apply(retry ? Slot.PREVIOUS_REFRESH : Slot.REFRESH),
                            row.getRefreshIssuedAt(),
                            row.getRefreshExpiresAt()),
                    invalidated(row.isRefreshInvalidated()));
        }
        return builder.build();
    }

    private static Consumer<Map<String, Object>> invalidated(boolean invalidated) {
        return metadata -> metadata.put(OAuth2Authorization.Token.INVALIDATED_METADATA_NAME, invalidated);
    }

    // ----- columns -----

    private static void write(
            OAuth2Authorization.Token<? extends OAuth2Token> token,
            Consumer<String> hash,
            Consumer<Instant> issuedAt,
            Consumer<Instant> expiresAt,
            Consumer<Boolean> invalidated) {
        OAuth2Token value = token == null ? null : token.getToken();
        hash.accept(value == null ? null : storedHashOf(value.getTokenValue()));
        issuedAt.accept(value == null ? null : value.getIssuedAt());
        expiresAt.accept(value == null ? null : value.getExpiresAt());
        invalidated.accept(token != null && token.isInvalidated());
    }

    private static void writeRequest(McpOAuthAuthorization row, OAuth2AuthorizationRequest request) {
        if (request == null) {
            return;
        }
        row.setRequestAuthorizationUri(request.getAuthorizationUri());
        row.setRequestRedirectUri(request.getRedirectUri());
        row.setRequestScopes(String.join(" ", request.getScopes()));
        row.setRequestState(request.getState());
        Map<String, String> additional = new HashMap<>();
        request.getAdditionalParameters().forEach((k, v) -> additional.put(k, String.valueOf(v)));
        row.setRequestAdditional(JSON.writeValueAsString(additional));
    }

    private static OAuth2AuthorizationRequest readRequest(McpOAuthAuthorization row, RegisteredClient client) {
        Map<String, Object> additional = row.getRequestAdditional() == null
                ? Map.of()
                : JSON.readValue(row.getRequestAdditional(), new TypeReference<Map<String, Object>>() {});
        return OAuth2AuthorizationRequest.authorizationCode()
                .authorizationUri(row.getRequestAuthorizationUri())
                .clientId(client.getClientId())
                .redirectUri(row.getRequestRedirectUri())
                .scopes(split(row.getRequestScopes()))
                .state(row.getRequestState())
                .additionalParameters(new HashMap<>(additional))
                .build();
    }

    private static Set<String> split(String spaced) {
        return spaced == null || spaced.isBlank()
                ? Set.of()
                : Arrays.stream(spaced.split(" ")).collect(Collectors.toCollection(LinkedHashSet::new));
    }

    /**
     * The hash to store for a value the framework hands back on save: a placeholder carries its
     * hash, and anything else is a value it just generated. Never for a lookup; see the class note.
     */
    private static String storedHashOf(String value) {
        return value.startsWith(PLACEHOLDER) ? value.substring(PLACEHOLDER.length()) : Sha256.hex(value);
    }
}
