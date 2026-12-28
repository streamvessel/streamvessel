package com.streamvessel.be.mcp.token;

import java.util.Collection;
import java.util.List;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;

public interface McpTokenScopeRepository extends JpaRepository<McpTokenScope, UUID> {

    List<McpTokenScope> findAllByTokenId(UUID tokenId);

    List<McpTokenScope> findAllByTokenIdIn(List<UUID> tokenIds);

    List<McpTokenScope> findAllByConnectionIdIn(Collection<UUID> connectionIds);
}
