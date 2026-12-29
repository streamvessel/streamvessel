package com.streamvessel.be.mcp;

import com.streamvessel.be.mcp.audit.CallerKind;
import com.streamvessel.be.mcp.token.FilePermission;
import com.streamvessel.be.mcp.token.FilePermissions;
import com.streamvessel.be.mcp.token.McpAutomationPermission;
import com.streamvessel.be.mcp.token.TokenScopes;
import java.util.Set;
import java.util.UUID;

/**
 * Who calls a file tool, and what they may do. Every tool takes it as an argument, so a tool never
 * depends on the thread it runs on. The MCP transport builds one from the bearer token
 * ({@code McpTokenCaller}).
 */
public interface ToolCaller {

    /** The account the call acts for. */
    Long userId();

    /** What the caller may do with files, everywhere it may go. */
    FilePermissions filePermissions();

    /** Where the caller may operate. {@link TokenScopes#UNRESTRICTED} means the whole account. */
    TokenScopes scopes();

    /** What the caller may do with automations. Independent of {@link #filePermissions()}. */
    McpAutomationPermission automations();

    /** What the rate limiter budgets this caller's calls against. */
    UUID rateLimitKey();

    /** Who acted, as the audit row records it. */
    CallerKind kind();

    /** The token that acted, or null when no token did. Recorded on the audit row. */
    UUID tokenId();

    /** The token's name as the user gave it, or null when no token acted. Recorded on activity rows. */
    default String tokenName() {
        return null;
    }

    /** Whether this account records tool calls to {@code audit_log}. */
    boolean auditLogEnabled();

    /** The refusal for a call needing {@code missing}, in words that tell the user where to allow it. */
    String missingPermissionsRefusal(Set<FilePermission> missing);
}
