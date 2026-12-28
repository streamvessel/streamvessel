package com.streamvessel.be.mcp.token;

import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;

public interface McpTokenScopeChangeRepository extends JpaRepository<McpTokenScopeChange, UUID> {}
