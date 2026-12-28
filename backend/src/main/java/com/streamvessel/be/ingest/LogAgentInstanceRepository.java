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

public interface LogAgentInstanceRepository extends JpaRepository<LogAgentInstance, LogAgentInstance.Key> {

    long countByAgentId(UUID agentId);

    List<LogAgentInstance> findByAgentIdIn(Collection<UUID> agentIds);

    @Transactional
    @Modifying
    @Query("""
            UPDATE LogAgentInstance i SET i.lastSeenAt = :now
            WHERE i.agentId = :agentId AND i.name = :name AND i.lastSeenAt < :staleBefore
            """)
    int touch(
            @Param("agentId") UUID agentId,
            @Param("name") String name,
            @Param("now") Instant now,
            @Param("staleBefore") Instant staleBefore);
}
