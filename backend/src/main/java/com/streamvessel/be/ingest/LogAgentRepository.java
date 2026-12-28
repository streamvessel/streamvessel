package com.streamvessel.be.ingest;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface LogAgentRepository extends JpaRepository<LogAgent, UUID> {

    Optional<LogAgent> findByClientId(String clientId);

    Optional<LogAgent> findByIdAndUserId(UUID id, Long userId);

    List<LogAgent> findByUserIdOrderByCreatedAtAsc(Long userId);

    /** Runs inside the caller's transaction ({@code S3ConnectionService#deleteConnection}). */
    @Modifying
    @Query("""
            UPDATE LogAgent a SET a.revokedAt = :now
            WHERE a.connectionId = :connectionId AND a.userId = :userId AND a.revokedAt IS NULL
            """)
    int revokeByConnection(
            @Param("userId") Long userId, @Param("connectionId") UUID connectionId, @Param("now") Instant now);
}
