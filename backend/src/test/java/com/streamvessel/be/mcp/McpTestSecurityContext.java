package com.streamvessel.be.mcp;

import com.streamvessel.be.mcp.token.FilePermissions;
import com.streamvessel.be.mcp.token.McpAutomationPermission;
import com.streamvessel.be.mcp.token.McpScope;
import com.streamvessel.be.mcp.token.McpTokenKind;
import com.streamvessel.be.mcp.token.TokenScopes;
import com.streamvessel.be.mcp.transport.McpTokenAuthentication;
import java.util.UUID;
import org.springframework.security.core.context.SecurityContextHolder;

/**
 * Seeds the authentication a tool body reads back through {@link McpCallContext}: the unit tier has
 * no filter chain to put it there.
 */
public final class McpTestSecurityContext {

    /** A token holding the preset {@code preset} stands for. */
    public static void authenticate(Long userId, McpScope preset) {
        authenticate(userId, preset.filePermissions());
    }

    public static void authenticate(Long userId, FilePermissions filePermissions) {
        authenticate(userId, filePermissions, TokenScopes.UNRESTRICTED);
    }

    public static void authenticate(Long userId, McpScope preset, TokenScopes scopes) {
        authenticate(userId, preset.filePermissions(), scopes);
    }

    public static void authenticate(Long userId, FilePermissions filePermissions, TokenScopes scopes) {
        seed(new McpTokenAuthentication(userId, filePermissions, UUID.randomUUID(), scopes));
    }

    /** A whole-account personal token named {@code agent}, holding {@code automations}; its id. */
    public static UUID authenticate(Long userId, McpScope preset, McpAutomationPermission automations) {
        UUID tokenId = UUID.randomUUID();
        seed(new McpTokenAuthentication(
                userId,
                preset.filePermissions(),
                tokenId,
                TokenScopes.UNRESTRICTED,
                false,
                McpTokenKind.PERSONAL,
                automations,
                "agent"));
        return tokenId;
    }

    private static void seed(McpTokenAuthentication authentication) {
        var context = SecurityContextHolder.createEmptyContext();
        context.setAuthentication(authentication);
        SecurityContextHolder.setContext(context);
    }

    private McpTestSecurityContext() {}
}
