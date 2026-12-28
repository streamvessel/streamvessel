package com.streamvessel.be.mcp.token;

import com.streamvessel.be.repository.UserRepository;
import com.streamvessel.be.util.Base64Url;
import com.streamvessel.be.util.Sha256;
import java.security.SecureRandom;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.stream.Collectors;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

@Service
@RequiredArgsConstructor
public class McpTokenService {

    public static final String TOKEN_PREFIX = "svmcp_";
    /** An OAuth access token. Distinct from {@link #TOKEN_PREFIX} so each takes its own lookup. */
    public static final String OAUTH_ACCESS_PREFIX = "svmcpa_";
    /** svmcp_ plus eight characters of the random part — enough to disambiguate in a token list. */
    private static final int DISPLAY_PREFIX_LENGTH = TOKEN_PREFIX.length() + 8;

    private static final Duration DEFAULT_LIFETIME = Duration.ofDays(90);
    private static final Duration MAX_LIFETIME = Duration.ofDays(365);
    /** The ceiling is a coarse safety limit, and the expiry is an absolute instant a client worked
     *  out on its own clock — so a UI whose "1 year" button is a few seconds ahead of this server
     *  must not be told that a year is more than a year. */
    private static final Duration CLOCK_SKEW_ALLOWANCE = Duration.ofDays(1);

    private static final SecureRandom RANDOM = new SecureRandom();

    private final McpAccessTokenRepository repository;
    private final McpTokenScopeRepository scopeRepository;
    private final UserRepository userRepository;
    private final McpTokenUsageRecorder usageRecorder;
    private final Clock clock;
    /** Empty outside the server role, where no OAuth access token is issued or accepted. */
    private final Optional<McpOAuthGrants> oauthGrants;

    private final List<McpTokenRevocationListener> revocationListeners;

    /** A whole-account token: it reaches everything its owner does. */
    public MintedToken mint(Long userId, String name, FilePermissions filePermissions, Instant expiresAt) {
        return mint(userId, name, filePermissions, expiresAt, List.of());
    }

    /**
     * @param expiresAt when the token stops working; null takes the default lifetime rather than
     *                  meaning never, and anything past the ceiling is refused — see
     *                  {@code resolveExpiry}.
     * @param scopes    where the token may operate; empty mints a whole-account token. The caller is
     *                  responsible for having checked that each connection is one this user reaches —
     *                  see {@code McpTokenController}, which resolves them before calling in.
     */
    // Transactional here too: the call below is on `this`, so it bypasses the proxy.
    @Transactional
    public MintedToken mint(
            Long userId, String name, FilePermissions filePermissions, Instant expiresAt, List<McpTokenScope> scopes) {
        return mint(
                userId, name, filePermissions, expiresAt, scopes, McpAutomationPermission.NONE, McpTokenPurpose.AGENT);
    }

    /**
     * @param filePermissions never empty: a token that may do nothing with files is refused
     * @param automations     independent of {@code filePermissions}; neither implies the other
     */
    @Transactional
    public MintedToken mint(
            Long userId,
            String name,
            FilePermissions filePermissions,
            Instant expiresAt,
            List<McpTokenScope> scopes,
            McpAutomationPermission automations,
            McpTokenPurpose purpose) {
        requireSomeFilePermission(filePermissions);
        byte[] secret = new byte[32];
        RANDOM.nextBytes(secret);
        String plaintext = TOKEN_PREFIX + Base64Url.encode(secret);

        McpAccessToken token = new McpAccessToken();
        token.setUserId(userId);
        token.setName(name);
        token.setTokenHash(Sha256.hex(plaintext));
        token.setTokenPrefix(plaintext.substring(0, DISPLAY_PREFIX_LENGTH));
        token.setFilePermissions(filePermissions);
        token.setAutomations(automations);
        token.setPurpose(purpose);
        token.setCreatedAt(clock.instant());
        token.setExpiresAt(resolveExpiry(expiresAt));
        return new MintedToken(saveWithScopes(token, scopes), plaintext);
    }

    /**
     * An empty set is refused rather than minted: it would make a token that authenticates and can
     * do nothing, which is never what the user meant.
     */
    private static void requireSomeFilePermission(FilePermissions filePermissions) {
        if (filePermissions.isEmpty()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Choose at least one file permission");
        }
    }

    /**
     * How long a newly minted token lives. There is no "never": the value is pasted into a
     * third-party AI client's config file, where nothing is watching for it to outlive its purpose,
     * so an omitted expiry takes the default rather than meaning forever. Past the ceiling the mint
     * is refused rather than quietly shortened: a caller told it has a decade and given a year would
     * find out when the token stopped working.
     */
    private Instant resolveExpiry(Instant requested) {
        Instant now = clock.instant();
        if (requested == null) {
            return now.plus(DEFAULT_LIFETIME);
        }
        if (requested.isAfter(now.plus(MAX_LIFETIME).plus(CLOCK_SKEW_ALLOWANCE))) {
            throw new ResponseStatusException(
                    HttpStatus.BAD_REQUEST, "A token may last at most " + MAX_LIFETIME.toDays() + " days");
        }
        return requested;
    }

    /** The scope rows of tokens the caller owns, by token id — one query for a whole listing. */
    @Transactional(readOnly = true)
    public Map<UUID, List<McpTokenScope>> scopesByToken(List<McpAccessToken> tokens) {
        return scopeRepository
                .findAllByTokenIdIn(tokens.stream().map(McpAccessToken::getId).toList())
                .stream()
                .collect(Collectors.groupingBy(McpTokenScope::getTokenId));
    }

    /**
     * Where {@code token} may operate. Not {@code @Transactional}, for the same reason
     * {@link #verify} is not: it is called from the same place, on the same request.
     */
    public TokenScopes scopesOf(McpAccessToken token) {
        return TokenScopes.of(scopeRepository.findAllByTokenId(token.getId()));
    }

    /**
     * Whether this token's account records tool calls. One projection read per request, on the same
     * path as the token itself, so a tool call does not read the setting again.
     */
    public boolean auditLogEnabled(McpAccessToken token) {
        return userRepository.findAuditLogEnabledById(token.getUserId()).orElse(true);
    }

    /** Read back by the next MCP request, which resolves the flag afresh; 404 when the row is gone. */
    @Transactional
    public void setAuditLogEnabled(Long userId, boolean enabled) {
        if (userRepository.updateAuditLogEnabled(userId, enabled) == 0) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        }
    }

    /**
     * Resolves a presented token, or empty when it is unknown, revoked, or expired.
     *
     * <p><strong>Deliberately not {@code @Transactional}.</strong> The usage write below is
     * {@code REQUIRES_NEW}; an outer transaction here would nest it, holding two pool connections
     * per call — a deadlock at {@code maximum-pool-size} concurrent calls, which a client's
     * opening burst of fresh tokens hits exactly. The entity comes back detached, which is fine:
     * {@link McpAccessToken} is flat, with no lazy associations.
     */
    public Optional<McpAccessToken> verify(String presented) {
        Instant now = clock.instant();
        // An OAuth access token resolves to its grant row; from there the path is shared.
        Optional<McpAccessToken> row = presented.startsWith(OAUTH_ACCESS_PREFIX)
                ? oauthGrants.flatMap(grants -> grants.grantOfAccessToken(Sha256.hex(presented), now))
                : repository.findByTokenHash(Sha256.hex(presented));
        Optional<McpAccessToken> token = row.filter(t -> t.isLiveAt(now));
        token.ifPresent(usageRecorder::recordUse);
        return token;
    }

    /** @return false when the token does not exist or belongs to another user — the caller 404s. */
    @Transactional
    public boolean revoke(Long userId, UUID tokenId) {
        return repository
                .findByIdAndUserId(tokenId, userId)
                .map(token -> {
                    revokeRow(token);
                    return true;
                })
                .orElse(false);
    }

    /**
     * Revokes a grant without an owner check, for the authorization server: a spent refresh token
     * presented again means one of its two holders is not the client. Transactional so the revocation
     * and the forgetting land together; it nests no {@code REQUIRES_NEW} purge.
     */
    @Transactional
    public void revokeGrant(UUID grantId) {
        repository.findById(grantId).filter(t -> t.getRevokedAt() == null).ifPresent(this::revokeRow);
    }

    private void revokeRow(McpAccessToken token) {
        token.setRevokedAt(clock.instant());
        repository.save(token);
        // The scope rows stay: no rows means whole-account, so deleting them would show a
        // narrowly-scoped revoked token as one that reached everything. A connection's
        // authorizations go, since nothing can use them any more.
        if (token.getKind() == McpTokenKind.OAUTH) {
            oauthGrants.ifPresent(grants -> grants.forget(token.getId()));
        }
        revocationListeners.forEach(listener -> listener.revoked(token.getId()));
    }

    /**
     * The grant row an OAuth connection is, written when its code is exchanged. It has no secret of
     * its own: it is reached through the access tokens the authorization server issues for it.
     *
     * @param scopes      the places chosen on the consent screen, already checked there; empty for
     *                    the whole account
     * @param filePermissions what the authorized scopes name; never empty
     * @param automations     chosen on the consent screen, independent of {@code filePermissions}
     */
    @Transactional
    public McpAccessToken createOAuthGrant(
            Long userId,
            String clientName,
            FilePermissions filePermissions,
            Instant expiresAt,
            List<McpTokenScope> scopes,
            McpAutomationPermission automations) {
        McpAccessToken grant = new McpAccessToken();
        grant.setKind(McpTokenKind.OAUTH);
        grant.setUserId(userId);
        grant.setName(clientName);
        requireSomeFilePermission(filePermissions);
        grant.setFilePermissions(filePermissions);
        grant.setAutomations(automations);
        grant.setCreatedAt(clock.instant());
        grant.setExpiresAt(expiresAt);
        return saveWithScopes(grant, scopes);
    }

    /** In the caller's transaction: a credential saved without its scope rows reaches the whole account. */
    private McpAccessToken saveWithScopes(McpAccessToken token, List<McpTokenScope> scopes) {
        McpAccessToken saved = repository.save(token);
        scopes.forEach(row -> row.setTokenId(saved.getId()));
        scopeRepository.saveAll(scopes);
        return saved;
    }

    /**
     * When a grant chosen on the consent screen expires: the same default and ceiling as a minted
     * token, but clamped rather than refused, since a refusal there would strand the user halfway
     * through connecting and the page offers only valid choices anyway.
     */
    public Instant oauthGrantExpiry(Long requestedDays) {
        Duration lifetime = requestedDays == null
                ? DEFAULT_LIFETIME
                : Duration.ofDays(Math.clamp(requestedDays, 1, MAX_LIFETIME.toDays()));
        return clock.instant().plus(lifetime);
    }

    @Transactional(readOnly = true)
    public List<McpAccessToken> list(Long userId) {
        return repository.findAllByUserIdOrderByCreatedAtDesc(userId);
    }
}
