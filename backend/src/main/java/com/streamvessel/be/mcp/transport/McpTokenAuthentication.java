package com.streamvessel.be.mcp.transport;

import com.streamvessel.be.mcp.token.FilePermissions;
import com.streamvessel.be.mcp.token.McpAutomationPermission;
import com.streamvessel.be.mcp.token.McpTokenKind;
import com.streamvessel.be.mcp.token.TokenScopes;
import java.util.List;
import java.util.UUID;
import lombok.Getter;
import org.springframework.security.authentication.AbstractAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;

/**
 * Authenticated MCP caller: user id, file permissions, the token's row id and the connections it was
 * restricted to — never the credential itself. The row id identifies which token is calling (what
 * {@code McpSessionCapFilter} budgets against) without carrying anything secret.
 *
 * <p>The scopes are resolved here rather than in each tool body: they are fixed for the life of
 * the token, and this is the one place that already has it in hand.
 */
@Getter
public class McpTokenAuthentication extends AbstractAuthenticationToken {

    private final Long userId;
    private final FilePermissions filePermissions;
    private final UUID tokenId;
    private final TokenScopes scopes;
    /** Whether this account records tool calls to {@code audit_log}. Resolved once per request. */
    private final boolean auditLogEnabled;
    /** A personal token or an OAuth connection: decides how a refusal tells the user to fix it. */
    private final McpTokenKind kind;
    /** What the token may do with automations; independent of {@link #filePermissions}. */
    private final McpAutomationPermission automations;
    /** The token's or OAuth client's name, recorded as who acted; never the credential. */
    private final String tokenName;

    public McpTokenAuthentication(Long userId, FilePermissions filePermissions, UUID tokenId, TokenScopes scopes) {
        this(
                userId,
                filePermissions,
                tokenId,
                scopes,
                false,
                McpTokenKind.PERSONAL,
                McpAutomationPermission.NONE,
                null);
    }

    public McpTokenAuthentication(
            Long userId,
            FilePermissions filePermissions,
            UUID tokenId,
            TokenScopes scopes,
            boolean auditLogEnabled,
            McpTokenKind kind,
            McpAutomationPermission automations,
            String tokenName) {
        // One flat authority: nothing may authorize by it, since it says nothing about what the token
        // may do. McpCallContext asks the permissions.
        super(List.of(new SimpleGrantedAuthority("MCP_TOKEN")));
        this.userId = userId;
        this.filePermissions = filePermissions;
        this.tokenId = tokenId;
        this.scopes = scopes;
        this.auditLogEnabled = auditLogEnabled;
        this.kind = kind;
        this.automations = automations;
        this.tokenName = tokenName;
        setAuthenticated(true);
    }

    @Override
    public Object getCredentials() {
        return null;
    }

    @Override
    public Object getPrincipal() {
        return userId;
    }
}
