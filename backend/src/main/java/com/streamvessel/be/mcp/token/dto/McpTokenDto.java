package com.streamvessel.be.mcp.token.dto;

import com.streamvessel.be.mcp.token.FilePermission;
import com.streamvessel.be.mcp.token.McpAccessToken;
import com.streamvessel.be.mcp.token.McpAutomationPermission;
import com.streamvessel.be.mcp.token.McpScope;
import com.streamvessel.be.mcp.token.McpTokenKind;
import com.streamvessel.be.mcp.token.McpTokenPurpose;
import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * Token metadata. Deliberately carries no hash and no secret.
 *
 * @param tokenPrefix null for an OAuth connection, which has no token of its own to recognise
 * @param kind        a token the user minted, or a connection an AI client made through OAuth
 * @param filePermissions    what the token may do with files
 * @param scope       the old tier nearest at or below the permissions, for a client built before
 *                    them; null when none fits. Computed, not stored; removed once the web app reads the permissions.
 * @param scopes where the token may operate; empty means the whole account. Listed because "what
 *               can this credential reach" is the question the token page exists to answer.
 */
public record McpTokenDto(
        UUID id,
        String name,
        String tokenPrefix,
        McpTokenKind kind,
        List<FilePermission> filePermissions,
        McpScope scope,
        McpAutomationPermission automations,
        McpTokenPurpose purpose,
        Instant createdAt,
        Instant lastUsedAt,
        Instant expiresAt,
        Instant revokedAt,
        List<McpTokenScopeDto> scopes) {

    public static McpTokenDto from(McpAccessToken token, List<McpTokenScopeDto> scopes) {
        return new McpTokenDto(
                token.getId(),
                token.getName(),
                token.getTokenPrefix(),
                token.getKind(),
                List.copyOf(token.getFilePermissions().granted()),
                token.getFilePermissions().nearestTier(),
                token.getAutomations(),
                token.getPurpose(),
                token.getCreatedAt(),
                token.getLastUsedAt(),
                token.getExpiresAt(),
                token.getRevokedAt(),
                scopes);
    }
}
