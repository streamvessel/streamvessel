package com.streamvessel.be.security.client;

import java.time.Instant;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

public interface ClientAccessTokenRepository extends JpaRepository<ClientAccessToken, UUID> {

    Optional<ClientAccessToken> findByTokenHash(String tokenHash);

    /**
     * Bounded and oldest-first, mirroring LoginChallengeRepository#deleteOlderThan: an unbounded
     * DELETE would hold locks and WAL for however large the backlog got, and without the ORDER BY
     * a backlog is purged by whatever order Postgres's plan returns rather than the oldest rows.
     * Native SQL because JPQL cannot express the limit.
     *
     * <p>{@code REQUIRES_NEW} so this write commits in a transaction of its own. The pool is
     * {@code maximum-pool-size=5}: a {@code @Transactional} caller holding its own connection
     * while this one waits for a second deadlocks the pool at three concurrent callers, so the
     * caller must never be transactional itself.
     */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    @Modifying
    @Query(value = """
            DELETE FROM client_access_token
            WHERE id IN (SELECT id FROM client_access_token
                         WHERE expires_at < :cutoff
                         ORDER BY expires_at
                         FETCH FIRST :maxRows ROWS ONLY)
            """, nativeQuery = true)
    int deleteExpiredBefore(@Param("cutoff") Instant cutoff, @Param("maxRows") int maxRows);
}
