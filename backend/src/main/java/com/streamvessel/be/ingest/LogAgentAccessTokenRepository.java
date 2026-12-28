package com.streamvessel.be.ingest;

import java.time.Instant;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

public interface LogAgentAccessTokenRepository extends JpaRepository<LogAgentAccessToken, String> {

    /**
     * The agent behind an unexpired token, in one query: revocation is checked on every request.
     * Joined to the secret too, so a token whose secret is gone or has expired stops authenticating
     * with it, rather than for up to 15 minutes after.
     */
    @Query("""
            SELECT a FROM LogAgentAccessToken t, LogAgent a, LogAgentSecret s
            WHERE t.tokenHash = :hash AND t.expiresAt > :now AND a.id = t.agentId AND s.id = t.secretId
              AND (s.expiresAt IS NULL OR s.expiresAt > :now)
            """)
    Optional<LogAgent> findAgentByToken(@Param("hash") String hash, @Param("now") Instant now);

    @Transactional
    @Modifying
    @Query("DELETE FROM LogAgentAccessToken t WHERE t.secretId = :secretId")
    int deleteBySecretId(@Param("secretId") UUID secretId);

    /**
     * Bounded and oldest-first, as ClientAccessTokenRepository#deleteExpiredBefore. {@code
     * REQUIRES_NEW}, so its caller must never be transactional — see the design note.
     */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    @Modifying
    @Query(value = """
            DELETE FROM log_agent_access_token
            WHERE token_hash IN (SELECT token_hash FROM log_agent_access_token
                                 WHERE expires_at < :cutoff
                                 ORDER BY expires_at
                                 FETCH FIRST :maxRows ROWS ONLY)
            """, nativeQuery = true)
    int deleteExpiredBefore(@Param("cutoff") Instant cutoff, @Param("maxRows") int maxRows);
}
