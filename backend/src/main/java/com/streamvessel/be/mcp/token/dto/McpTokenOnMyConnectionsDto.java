package com.streamvessel.be.mcp.token.dto;

import com.streamvessel.be.mcp.token.FilePermission;
import com.streamvessel.be.mcp.token.McpTokenKind;
import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * Another user's key or app that names one of the caller's connections, for the owner's view.
 *
 * @param holderEmail null for an account with none
 * @param scopes      only the places on the caller's connections
 */
public record McpTokenOnMyConnectionsDto(
        UUID tokenId,
        String holderEmail,
        String name,
        McpTokenKind kind,
        List<FilePermission> filePermissions,
        Instant expiresAt,
        Instant lastUsedAt,
        List<McpTokenScopeDto> scopes) {}
