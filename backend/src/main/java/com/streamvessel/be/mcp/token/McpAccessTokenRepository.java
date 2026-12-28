package com.streamvessel.be.mcp.token;

import jakarta.persistence.LockModeType;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface McpAccessTokenRepository extends JpaRepository<McpAccessToken, UUID> {

    Optional<McpAccessToken> findByTokenHash(String tokenHash);

    List<McpAccessToken> findAllByUserIdOrderByCreatedAtDesc(Long userId);

    Optional<McpAccessToken> findByIdAndUserId(UUID id, Long userId);

    /** Locked so two removals at once cannot each see a second place and leave none. */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select t from McpAccessToken t where t.id = :id and t.userId = :userId")
    Optional<McpAccessToken> findByIdAndUserIdAndLock(@Param("id") UUID id, @Param("userId") Long userId);
}
