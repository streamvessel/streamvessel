package com.streamvessel.be.webhook;

import com.streamvessel.be.mcp.token.McpAccessToken;
import com.streamvessel.be.mcp.token.McpAccessTokenRepository;
import com.streamvessel.be.mcp.token.McpTokenService;
import com.streamvessel.be.mcp.token.TokenScopes;
import com.streamvessel.be.repository.UserRepository;
import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.share.ConnectionShareService;
import com.streamvessel.be.service.storage.StorageGateway;
import java.time.Clock;
import java.time.Instant;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

/**
 * The storage an automation may reach, composed afresh for every check, send and test: its owner's
 * connection or share, narrowed by the token that created it, as MCP composes it
 * ({@link ConnectionAccess#effectiveGrant}).
 */
@Component
@RequiredArgsConstructor
public class AutomationGateways {

    private final UserRepository users;
    private final McpAccessTokenRepository tokens;
    private final McpTokenService tokenService;
    private final ConnectionShareService shares;
    private final S3ClientProvider clients;
    private final Clock clock;

    /** Why an automation can no longer reach a file; {@link #getMessage} is shown to the user. */
    public static class AccessLost extends Exception {

        public enum Reason {
            ACCOUNT_GONE("Not sent: the account is gone."),
            TOKEN_ENDED("Not sent: the token that set this automation up has ended."),
            FOLDER_OUT_OF_REACH("Not sent: the automation can no longer reach its folder."),
            FILE_UNREADABLE("Not sent: the automation can no longer read this file."),
            FILE_NOT_WATCHED("Not sent: the automation now watches another folder.");

            private final String message;

            Reason(String message) {
                this.message = message;
            }
        }

        private final Reason reason;

        public AccessLost(Reason reason) {
            super(reason.message);
            this.reason = reason;
        }

        public Reason reason() {
            return reason;
        }
    }

    public StorageGateway open(WebhookSubscription automation) throws AccessLost {
        return open(
                automation.getUserId(),
                automation.getTokenId(),
                automation.getConnectionId(),
                automation.getBucket(),
                automation.getPrefix());
    }

    /** {@code tokenId} null: set up in the web app, with no token narrowing it. */
    public StorageGateway open(Long ownerId, UUID tokenId, UUID connectionId, String bucket, String folder)
            throws AccessLost {
        User owner = users.findById(ownerId).orElseThrow(() -> new AccessLost(AccessLost.Reason.ACCOUNT_GONE));
        TokenScopes scopes = scopesOf(tokenId);
        ConnectionAccess access = AutomationFolderAccess.resolve(shares, owner, scopes, connectionId, bucket, folder)
                .orElseThrow(() -> new AccessLost(AccessLost.Reason.FOLDER_OUT_OF_REACH));
        return gateway(access, scopes, connectionId, bucket);
    }

    /** As {@link #open(WebhookSubscription)}, and {@code key} must still be readable through it. */
    public StorageGateway openToRead(WebhookSubscription automation, String key) throws AccessLost {
        StorageGateway gateway = open(automation);
        SharePermission held = gateway.permissionAt(automation.getBucket(), key);
        if (held == null || !held.covers(SharePermission.READ)) {
            throw new AccessLost(AccessLost.Reason.FILE_UNREADABLE);
        }
        return gateway;
    }

    /**
     * The folder {@code user} may watch, inside {@code scopes}; the same 404 as an unknown
     * connection otherwise, so a scoped token cannot probe for what it was not given.
     */
    public ConnectionAccess requireFolder(
            User user, TokenScopes scopes, UUID connectionId, String bucket, String folder) {
        return AutomationFolderAccess.resolve(shares, user, scopes, connectionId, bucket, folder)
                .orElseThrow(ConnectionShareService::connectionNotFound);
    }

    public StorageGateway gateway(ConnectionAccess access, TokenScopes scopes, UUID connectionId, String bucket) {
        return clients.getStorageGateway(access, scopes.grantFor(connectionId), bucket);
    }

    private TokenScopes scopesOf(UUID tokenId) throws AccessLost {
        if (tokenId == null) {
            return TokenScopes.UNRESTRICTED;
        }
        Instant now = clock.instant();
        McpAccessToken token = tokens.findById(tokenId)
                .filter(row -> row.isLiveAt(now))
                .orElseThrow(() -> new AccessLost(AccessLost.Reason.TOKEN_ENDED));
        // Checked on every run too: an automation made before the file permissions by a key that
        // now holds less must not keep reading for it.
        if (!WebhookCaller.mayWatchFolders(token.getFilePermissions())) {
            throw new AccessLost(AccessLost.Reason.FILE_UNREADABLE);
        }
        return tokenService.scopesOf(token);
    }
}
