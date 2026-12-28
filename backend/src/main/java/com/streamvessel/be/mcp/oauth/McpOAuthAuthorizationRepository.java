package com.streamvessel.be.mcp.oauth;

import com.streamvessel.be.mcp.token.McpAccessToken;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

interface McpOAuthAuthorizationRepository extends JpaRepository<McpOAuthAuthorization, String> {

    /**
     * Every lookup the framework makes is by a token value: the consent state, a code, an access
     * token, or the current or previous refresh token.
     */
    @Query("""
            SELECT a FROM McpOAuthAuthorization a
            WHERE a.stateHash = :hash OR a.codeHash = :hash OR a.accessHash = :hash
               OR a.refreshHash = :hash OR a.previousRefreshHash = :hash
            """)
    Optional<McpOAuthAuthorization> findByAnyHash(@Param("hash") String hash);

    /**
     * The grant an OAuth access token belongs to, in one query on the bearer path: the current access
     * token or the one it replaced, each while unexpired, and neither once a replayed code has
     * invalidated what the authorization issued. The grant's own revocation and expiry are checked by
     * the caller, as for a personal token.
     */
    @Query("""
            SELECT t FROM McpAccessToken t, McpOAuthAuthorization a
            WHERE a.grantId = t.id AND a.accessInvalidated = false
              AND ((a.accessHash = :hash AND a.accessExpiresAt > :now)
                OR (a.previousAccessHash = :hash AND a.previousAccessExpiresAt > :now))
            """)
    Optional<McpAccessToken> findGrantByAccessHash(@Param("hash") String hash, @Param("now") Instant now);

    /** The grants a user approved for a client sending them back to this exact redirect URI. */
    @Query("""
            SELECT DISTINCT a.grantId FROM McpOAuthAuthorization a
            WHERE a.consentUserId = :userId AND a.requestRedirectUri = :uri AND a.grantId IS NOT NULL
            """)
    List<UUID> findGrantIdsByUserAndRedirect(@Param("userId") Long userId, @Param("uri") String uri);

    /**
     * Codes a user approved through this redirect URI and the client has not exchanged yet, which
     * would otherwise become a grant after the URI was taken off the user's list.
     */
    @Transactional
    @Modifying
    @Query("""
            DELETE FROM McpOAuthAuthorization a
            WHERE a.consentUserId = :userId AND a.requestRedirectUri = :uri AND a.grantId IS NULL
            """)
    int deleteUnexchangedByUserAndRedirect(@Param("userId") Long userId, @Param("uri") String uri);

    @Transactional
    @Modifying
    @Query("DELETE FROM McpOAuthAuthorization a WHERE a.grantId = :grantId")
    int deleteByGrant(@Param("grantId") UUID grantId);

    /**
     * Authorizations never exchanged for tokens: abandoned at the consent screen, or a code that was
     * never redeemed. Bounded and oldest-first, and {@code REQUIRES_NEW} with a caller that is never
     * transactional itself, for the same reasons as {@code ClientAccessTokenRepository#deleteExpiredBefore}.
     */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    @Modifying
    @Query(value = """
            DELETE FROM mcp_oauth_authorization
            WHERE id IN (SELECT id FROM mcp_oauth_authorization
                         WHERE grant_id IS NULL AND created_at < :cutoff
                         ORDER BY created_at
                         FETCH FIRST :maxRows ROWS ONLY)
            """, nativeQuery = true)
    int deleteAbandonedBefore(@Param("cutoff") Instant cutoff, @Param("maxRows") int maxRows);

    /**
     * Authorizations whose refresh token has expired, so nothing can use them: every access token
     * they issued expired long before. A revoked grant's rows go when it is revoked.
     */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    @Modifying
    @Query(value = """
            DELETE FROM mcp_oauth_authorization
            WHERE id IN (SELECT id FROM mcp_oauth_authorization
                         WHERE refresh_expires_at < :now
                         ORDER BY refresh_expires_at
                         FETCH FIRST :maxRows ROWS ONLY)
            """, nativeQuery = true)
    int deleteExpired(@Param("now") Instant now, @Param("maxRows") int maxRows);
}
