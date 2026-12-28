package com.streamvessel.be.mcp;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.when;

import com.streamvessel.be.mcp.token.McpTokenScope;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.UserService;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.share.ConnectionShareService;
import com.streamvessel.be.service.share.Grant;
import java.util.List;
import java.util.UUID;

/**
 * Stubs the two lookups {@link McpCallContext} makes before it can hand back a gateway: the token's
 * user, and how that user reaches the connection. The unit tier has neither a database nor the
 * share service behind it.
 */
public final class McpTestAccess {

    public static User user(Long id) {
        User user = new User();
        user.setId(id);
        user.setEmail("user-" + id + "@example.com");
        return user;
    }

    /** Just the token's user, for a tool that resolves no connection. */
    public static User userResolvedBy(UserService userService, Long userId) {
        User user = user(userId);
        when(userService.getUserById(userId)).thenReturn(user);
        return user;
    }

    /** The caller owns the connection — the shape every tool test used before sharing existed. */
    public static User asOwner(
            UserService userService, ConnectionShareService shareService, Long userId, S3ConnectionEntity connection) {
        return resolving(userService, shareService, userId, ConnectionAccess.asOwner(connection));
    }

    /** The connection is someone else's, shared with the caller under {@code grant}. */
    public static User asRecipient(
            UserService userService,
            ConnectionShareService shareService,
            Long userId,
            S3ConnectionEntity connection,
            Grant grant) {
        return resolving(userService, shareService, userId, ConnectionAccess.asRecipient(connection, grant, List.of()));
    }

    /** One scope row, the shape three test tiers each built by hand. */
    public static McpTokenScope scope(UUID connectionId, String bucket, String keyPrefix) {
        McpTokenScope scope = new McpTokenScope();
        scope.setConnectionId(connectionId);
        scope.setBucket(bucket);
        scope.setKeyPrefix(keyPrefix);
        return scope;
    }

    private static User resolving(
            UserService userService, ConnectionShareService shareService, Long userId, ConnectionAccess access) {
        User user = user(userId);
        when(userService.getUserById(userId)).thenReturn(user);
        when(shareService.resolveAccess(any(User.class), any(UUID.class))).thenReturn(access);
        return user;
    }

    private McpTestAccess() {}
}
