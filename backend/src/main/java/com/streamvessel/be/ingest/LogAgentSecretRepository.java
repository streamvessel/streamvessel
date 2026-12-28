package com.streamvessel.be.ingest;

import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.transaction.annotation.Transactional;

public interface LogAgentSecretRepository extends JpaRepository<LogAgentSecret, UUID> {

    List<LogAgentSecret> findByAgentId(UUID agentId);

    List<LogAgentSecret> findByAgentIdIn(Collection<UUID> agentIds);

    /**
     * At most one write a minute per secret, however many containers share it — the condition does
     * the throttling, so concurrent token requests do not each rewrite the row.
     */
    @Transactional
    @Modifying
    @Query("""
            UPDATE LogAgentSecret s SET s.lastUsedAt = :now
            WHERE s.id = :id AND (s.lastUsedAt IS NULL OR s.lastUsedAt < :staleBefore)
            """)
    int touch(@Param("id") UUID id, @Param("now") Instant now, @Param("staleBefore") Instant staleBefore);
}
