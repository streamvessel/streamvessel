package com.streamvessel.be.mcp.oauth;

import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;

interface McpTrustedRedirectUriRepository extends JpaRepository<McpTrustedRedirectUri, UUID> {

    List<McpTrustedRedirectUri> findAllByUserIdOrderByCreatedAtAsc(Long userId);

    Optional<McpTrustedRedirectUri> findByUserIdAndUri(Long userId, String uri);

    Optional<McpTrustedRedirectUri> findByIdAndUserId(UUID id, Long userId);

    long countByUserId(Long userId);
}
