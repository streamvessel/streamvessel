package com.streamvessel.be.mcp.transport;

import com.streamvessel.be.mcp.ToolCaller;
import com.streamvessel.be.mcp.audit.CallerKind;
import com.streamvessel.be.mcp.token.FilePermission;
import com.streamvessel.be.mcp.token.FilePermissions;
import com.streamvessel.be.mcp.token.McpAutomationPermission;
import com.streamvessel.be.mcp.token.McpTokenKind;
import com.streamvessel.be.mcp.token.TokenScopes;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;

/** An MCP token calling a tool: a personal token or an OAuth connection. Budgeted and audited by token. */
public record McpTokenCaller(
        Long userId,
        FilePermissions filePermissions,
        UUID tokenId,
        TokenScopes scopes,
        boolean auditLogEnabled,
        McpTokenKind tokenKind,
        McpAutomationPermission automations,
        String tokenName)
        implements ToolCaller {

    /** The caller the bearer filter authenticated. */
    public static McpTokenCaller of(McpTokenAuthentication authentication) {
        return new McpTokenCaller(
                authentication.getUserId(),
                authentication.getFilePermissions(),
                authentication.getTokenId(),
                authentication.getScopes(),
                authentication.isAuditLogEnabled(),
                authentication.getKind(),
                authentication.getAutomations(),
                authentication.getTokenName());
    }

    @Override
    public UUID rateLimitKey() {
        return tokenId;
    }

    @Override
    public CallerKind kind() {
        return CallerKind.MCP_TOKEN;
    }

    /**
     * Names the permissions in the words the web app shows, so the user can find the switch. A
     * connection's user never handled a token, so asking for one sends the model after something
     * that does not exist; what fixes it is reconnecting and allowing more.
     */
    @Override
    public String missingPermissionsRefusal(Set<FilePermission> missing) {
        String names = missing.stream()
                .map(permission -> '"' + permission.label() + '"')
                .collect(Collectors.joining(" and "));
        return tokenKind == McpTokenKind.OAUTH
                ? "This connection was not allowed %s, which this operation needs. Reconnect StreamVessel in "
                                .formatted(names)
                        + "your AI client and allow it."
                : "This token was not given %s, which this operation needs. The user can make a new token with it on the MCP access page."
                        .formatted(names);
    }
}
