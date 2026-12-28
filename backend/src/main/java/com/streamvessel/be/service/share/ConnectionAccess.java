package com.streamvessel.be.service.share;

import com.streamvessel.be.repository.entity.ConnectionShareEntity;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.util.BucketPath;
import java.util.List;

/**
 * What a caller may do with one connection: the connection itself plus, for a non-owner, the
 * shares granting them access and the {@link Grant} derived from them. An owner carries neither;
 * their limit is the connection's own {@code bucketPath}.
 */
public record ConnectionAccess(
        S3ConnectionEntity connection, boolean owner, Grant grant, List<ConnectionShareEntity> shares) {

    /**
     * Everything that restricts a call on this connection, composed with {@code extra} — a
     * per-token scope, or {@link Grant#UNRESTRICTED} where the caller has no second restriction.
     * An owner is limited by the connection's own {@code bucketPath}; a recipient by the scopes
     * shared with them, which are already narrowed to that same path.
     */
    public Grant effectiveGrant(Grant extra) {
        Grant connectionScope = Grant.ofConnectionScope(BucketPath.parse(connection.getBucketPath()));
        // Intersected for a recipient too, though toGrant already narrowed their share to the same
        // path: it makes the result self-contained, so the gateway needs one decorator, not one
        // per restriction.
        Grant caller = owner ? connectionScope : grant.intersect(connectionScope);
        return extra.intersect(caller);
    }

    public static ConnectionAccess asOwner(S3ConnectionEntity connection) {
        return new ConnectionAccess(connection, true, Grant.NONE, List.of());
    }

    public static ConnectionAccess asRecipient(
            S3ConnectionEntity connection, Grant grant, List<ConnectionShareEntity> shares) {
        return new ConnectionAccess(connection, false, grant, shares);
    }
}
