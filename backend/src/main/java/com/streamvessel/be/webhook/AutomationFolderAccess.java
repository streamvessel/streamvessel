package com.streamvessel.be.webhook;

import com.streamvessel.be.mcp.token.TokenScopes;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.ConnectorGuard;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.share.ConnectionShareService;
import java.util.Optional;
import java.util.UUID;

/**
 * The one rule for whether an automation may watch a folder. Creating an automation and every check
 * on the worker ask it, so the API never accepts a watch the worker would then turn off, or the
 * other way round.
 */
public final class AutomationFolderAccess {

    private AutomationFolderAccess() {}

    public static Optional<ConnectionAccess> resolve(
            ConnectionShareService shares,
            User user,
            TokenScopes scopes,
            UUID connectionId,
            String bucket,
            String folder) {
        if (!scopes.covers(connectionId)) {
            return Optional.empty();
        }
        return shares.findAccess(user, connectionId)
                .filter(access -> ConnectorGuard.isS3(access.connection())
                        && access.effectiveGrant(scopes.grantFor(connectionId))
                                .listing()
                                .listablePrefix(bucket, folder)
                                .isPresent());
    }
}
