package com.streamvessel.be.assistant.tool;

import com.streamvessel.be.mcp.ToolCaller;
import com.streamvessel.be.mcp.audit.CallerKind;
import com.streamvessel.be.mcp.token.FilePermission;
import com.streamvessel.be.mcp.token.FilePermissions;
import com.streamvessel.be.mcp.token.McpAutomationPermission;
import com.streamvessel.be.mcp.token.TokenScopes;
import java.nio.charset.StandardCharsets;
import java.util.Set;
import java.util.UUID;

/**
 * The signed-in user running the assistant. It holds all four file permissions: what the user's own
 * access allows is decided per connection, by ownership or the share's level inside the gateway. No
 * automations: the assistant leaves those tools out.
 */
public record AssistantCaller(Long userId, boolean auditLogEnabled) implements ToolCaller {

    @Override
    public FilePermissions filePermissions() {
        return FilePermissions.ON_CURRENT_FILE;
    }

    @Override
    public TokenScopes scopes() {
        return TokenScopes.UNRESTRICTED;
    }

    @Override
    public McpAutomationPermission automations() {
        return McpAutomationPermission.NONE;
    }

    /** One budget per user, apart from every MCP token's. */
    @Override
    public UUID rateLimitKey() {
        return UUID.nameUUIDFromBytes(("assistant:" + userId).getBytes(StandardCharsets.UTF_8));
    }

    @Override
    public CallerKind kind() {
        return CallerKind.ASSISTANT;
    }

    @Override
    public UUID tokenId() {
        return null;
    }

    /** Not reached: the caller holds every permission. Worded for the model all the same. */
    @Override
    public String missingPermissionsRefusal(Set<FilePermission> missing) {
        return "The assistant is not allowed to do this here.";
    }
}
