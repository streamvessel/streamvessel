package com.streamvessel.be.webhook;

import com.streamvessel.be.mcp.token.FilePermissions;
import com.streamvessel.be.mcp.token.TokenScopes;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.storage.FileOperation;
import com.streamvessel.be.webhook.dto.ActorType;
import java.util.UUID;

/**
 * Who is calling {@code /api/webhooks}: a web session, or an MCP token (personal or OAuth).
 *
 * @param tokenId    null for a session
 * @param name       the token's name, recorded as the actor; null for a session
 * @param scopes     unrestricted for a session
 * @param filePermissions the token's; all four for a session
 */
public record WebhookCaller(
        User user, ActorType type, UUID tokenId, String name, TokenScopes scopes, FilePermissions filePermissions) {

    /** A session, which reaches whatever its user does. */
    public static WebhookCaller webSession(User user) {
        return new WebhookCaller(
                user, ActorType.WEB, null, null, TokenScopes.UNRESTRICTED, FilePermissions.ON_CURRENT_FILE);
    }

    /**
     * An automation lists its folder and sends a link to each new file, so whoever sets one up must
     * be allowed to list and open files; a write-only key must not get a reader by proxy.
     */
    public static boolean mayWatchFolders(FilePermissions filePermissions) {
        return filePermissions.allows(FileOperation.LIST) && filePermissions.allows(FileOperation.OPEN);
    }

    /** Only the browser session can approve or remove an address. */
    boolean webSession() {
        return type == ActorType.WEB;
    }

    boolean isToken() {
        return tokenId != null;
    }

    Long userId() {
        return user.getId();
    }
}
