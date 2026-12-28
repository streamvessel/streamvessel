package com.streamvessel.be.mcp.audit;

import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.JpaSpecificationExecutor;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface AuditLogRepository
        extends JpaRepository<AuditLogEntry, UUID>, JpaSpecificationExecutor<AuditLogEntry> {

    @Query("select distinct e.action from AuditLogEntry e where e.userId = :userId"
            + " and e.createdAt >= :from and e.createdAt < :to order by e.action")
    List<String> findActions(@Param("userId") Long userId, @Param("from") Instant from, @Param("to") Instant to);
}
