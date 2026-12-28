package com.streamvessel.be.mcp.token;

import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.service.share.Grant;
import com.streamvessel.be.service.share.ShareScope;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.stream.Collectors;

/**
 * Where one token may operate, as a grant per connection. Built when the bearer is authenticated
 * and carried on the authentication, so a tool body reads no rows of its own.
 *
 * An empty map is a whole-account token — every token minted before scoping existed — and is
 * why {@link #UNRESTRICTED} is not the same value as a map that happens to grant nothing. A token
 * that names connections reaches those and no others: a connection it does not name reads exactly
 * like one that does not exist, so a scoped token cannot enumerate what it was not given.
 */
public record TokenScopes(Map<UUID, Grant> byConnection) {

    public static final TokenScopes UNRESTRICTED = new TokenScopes(Map.of());

    /**
     * Rows into grants. Each says only where, so it is a FULL scope: what the token may do there is
     * its {@link FilePermissions}, applied beside the grant because no share level can express a set
     * such as write-only.
     */
    public static TokenScopes of(List<McpTokenScope> rows) {
        if (rows.isEmpty()) {
            return UNRESTRICTED;
        }
        return new TokenScopes(rows.stream()
                .collect(Collectors.groupingBy(
                        McpTokenScope::getConnectionId,
                        Collectors.collectingAndThen(
                                Collectors.mapping(
                                        row -> new ShareScope(
                                                row.getBucket(), row.getKeyPrefix(), SharePermission.FULL),
                                        Collectors.toList()),
                                Grant::new))));
    }

    /** True when this token names no connections at all and so reaches whatever its owner does. */
    public boolean isUnrestricted() {
        return byConnection.isEmpty();
    }

    /** True when the token may see {@code connectionId} — false is a 404, never a 403. */
    public boolean covers(UUID connectionId) {
        return isUnrestricted() || byConnection.containsKey(connectionId);
    }

    /** What the token allows on one connection, before the connection's own limits apply. */
    public Grant grantFor(UUID connectionId) {
        return isUnrestricted() ? Grant.UNRESTRICTED : byConnection.getOrDefault(connectionId, Grant.NONE);
    }
}
