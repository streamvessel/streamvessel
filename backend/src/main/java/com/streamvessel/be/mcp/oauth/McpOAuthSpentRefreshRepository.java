package com.streamvessel.be.mcp.oauth;

import java.time.Instant;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

interface McpOAuthSpentRefreshRepository extends JpaRepository<McpOAuthSpentRefresh, String> {

    @Transactional
    @Modifying
    @Query("DELETE FROM McpOAuthSpentRefresh s WHERE s.grantId = :grantId")
    int deleteByGrant(@Param("grantId") UUID grantId);

    /** Bounded and oldest-first, like the other purges in {@link McpOAuthAuthorizationRepository}. */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    @Modifying
    @Query(value = """
            DELETE FROM mcp_oauth_spent_refresh
            WHERE hash IN (SELECT hash FROM mcp_oauth_spent_refresh
                           WHERE expires_at < :now
                           ORDER BY expires_at
                           FETCH FIRST :maxRows ROWS ONLY)
            """, nativeQuery = true)
    int deleteExpired(@Param("now") Instant now, @Param("maxRows") int maxRows);
}
