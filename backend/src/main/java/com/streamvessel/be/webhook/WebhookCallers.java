package com.streamvessel.be.webhook;

import com.streamvessel.be.mcp.McpCallContext;
import com.streamvessel.be.mcp.token.McpAutomationPermission;
import com.streamvessel.be.mcp.token.McpTokenKind;
import com.streamvessel.be.mcp.transport.McpTokenAuthentication;
import com.streamvessel.be.security.client.ClientTokenAuthentication;
import com.streamvessel.be.service.AuthService;
import com.streamvessel.be.service.UserService;
import com.streamvessel.be.webhook.dto.ActorType;
import com.streamvessel.be.webhook.dto.WebhookErrorCode;
import lombok.RequiredArgsConstructor;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.stereotype.Component;

/**
 * Resolves the caller of {@code /api/webhooks}: the browser session, which holds every permission
 * as the account's owner, or an MCP token, whose automations permission {@link McpCallContext}
 * decides. The extension's client token is refused: the API is promised to those two only. The
 * MCP automation tools resolve their caller here too, so a tool and a REST call act as one actor.
 */
@Component
@RequiredArgsConstructor
public class WebhookCallers {

    private final AuthService authService;
    private final UserService userService;
    private final McpCallContext mcpCallContext;

    public WebhookCaller require(McpAutomationPermission needed) {
        Authentication authentication = SecurityContextHolder.getContext().getAuthentication();
        if (authentication instanceof ClientTokenAuthentication) {
            throw new WebhookException(
                    WebhookErrorCode.AutomationsNotAllowed, "Automations aren't available to the extension.");
        }
        if (authentication instanceof McpTokenAuthentication token) {
            if (!mcpCallContext.allowsAutomations(needed)) {
                throw new WebhookException(WebhookErrorCode.AutomationsNotAllowed, McpCallContext.AUTOMATIONS_REFUSAL);
            }
            return new WebhookCaller(
                    userService.getUserById(token.getUserId()),
                    token.getKind() == McpTokenKind.OAUTH ? ActorType.OAUTH : ActorType.TOKEN,
                    token.getTokenId(),
                    token.getTokenName(),
                    token.getScopes(),
                    token.getFilePermissions());
        }
        return WebhookCaller.webSession(authService.getUser());
    }

    /** For address approval and removal, so a token cannot approve its own hosts. */
    WebhookCaller requireWebSession() {
        if (SecurityContextHolder.getContext().getAuthentication() instanceof McpTokenAuthentication) {
            throw new WebhookException(
                    WebhookErrorCode.WebSessionRequired, "Only you, signed in to StreamVessel, can do this.");
        }
        return require(McpAutomationPermission.MANAGE);
    }
}
