package com.streamvessel.be.mcp.oauth;

import java.time.Instant;
import java.util.Optional;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

public interface McpOAuthClientRepository extends JpaRepository<McpOAuthClient, String> {

    Optional<McpOAuthClient> findByClientId(String clientId);

    /**
     * Clients last registered or fetched before {@code cutoff} that no authorization refers to. DCR
     * registers a new client on every fresh connection, so without this the table only grows. A
     * metadata document's row ages from its last fetch, so a fresh row is never removed under the
     * request that read it. Bounded and oldest-first by the same age, and {@code REQUIRES_NEW} with
     * a caller that is never transactional itself, for the same reasons as
     * {@code ClientAccessTokenRepository#deleteExpiredBefore}.
     */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    @Modifying
    @Query(value = """
            DELETE FROM mcp_oauth_client
            WHERE id IN (SELECT c.id FROM mcp_oauth_client c
                         WHERE COALESCE(c.metadata_fetched_at, c.created_at) < :cutoff
                           AND NOT EXISTS (SELECT 1 FROM mcp_oauth_authorization a
                                           WHERE a.registered_client_id = c.id)
                         ORDER BY COALESCE(c.metadata_fetched_at, c.created_at)
                         FETCH FIRST :maxRows ROWS ONLY)
            """, nativeQuery = true)
    int deleteUnusedBefore(@Param("cutoff") Instant cutoff, @Param("maxRows") int maxRows);
}
