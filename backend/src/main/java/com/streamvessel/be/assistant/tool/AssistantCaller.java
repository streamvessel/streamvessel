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
 * The signed-in user running the assistant, holding MCP file permissions and places as a token does
 * (docs/design-notes/assistant.md, The limit). The two-argument form holds everything the user
 * reaches: the runner reads with it to build a card, never to run a call the model asked for. No
 * automations: the assistant leaves those tools out.
 */
public record AssistantCaller(Long userId, boolean auditLogEnabled, FilePermissions filePermissions, TokenScopes scopes)
        implements ToolCaller {

    public AssistantCaller(Long userId, boolean auditLogEnabled) {
        this(userId, auditLogEnabled, FilePermissions.ON_CURRENT_FILE, TokenScopes.UNRESTRICTED);
    }

    /** The same user, holding only {@code permissions} in {@code places}. */
    public AssistantCaller limitedTo(FilePermissions permissions, TokenScopes places) {
        return new AssistantCaller(userId, auditLogEnabled, permissions, places);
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

    /** Reached only if a call was classified wrong: the runner asks before a call needs more. */
    @Override
    public String missingPermissionsRefusal(Set<FilePermission> missing) {
        return "The assistant is not allowed to do this here.";
    }
}
