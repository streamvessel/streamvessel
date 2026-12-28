package com.streamvessel.be.mcp.token.dto;

import com.streamvessel.be.mcp.token.FilePermission;
import com.streamvessel.be.mcp.token.McpAutomationPermission;
import com.streamvessel.be.mcp.token.McpScope;
import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * The mint response — the only place the plaintext token is ever returned.
 *
 * @param filePermissions what the token may do with files
 * @param scope           the old tier nearest at or below them, for a client built before them; null
 *                        when none fits. Computed, not stored; removed once the web app reads the permissions.
 * @param expiresAt when it stops working. Returned because the server picks this when the request
 *                  omits it, so it is otherwise a date the caller was never told.
 */
public record CreatedMcpTokenDto(
        UUID id,
        String name,
        List<FilePermission> filePermissions,
        McpScope scope,
        McpAutomationPermission automations,
        Instant expiresAt,
        String token) {}
