package com.streamvessel.be.controller.dto.settings;

import com.streamvessel.be.repository.entity.ConnectionShareEntity;
import com.streamvessel.be.repository.entity.HistoryAccess;
import com.streamvessel.be.repository.entity.SharePermission;
import java.util.UUID;

/**
 * One scope of a shared connection. An empty {@code bucket} means every bucket on the connection;
 * an empty {@code keyPrefix} means the whole bucket. {@code viaPublicLink}: the recipient added
 * it from a public link, and it ends with that link. {@code history}: what the scope allows of a
 * file's history, clamped to its level; for display, like the rest.
 */
public record SharedScopeDto(
        UUID shareId,
        String bucket,
        String keyPrefix,
        SharePermission permission,
        boolean viaPublicLink,
        HistoryAccess history) {

    public static SharedScopeDto fromEntity(ConnectionShareEntity share) {
        boolean viaPublicLink = share.getPublicLinkId() != null;
        return new SharedScopeDto(
                share.getId(),
                share.getBucket(),
                share.getKeyPrefix(),
                share.getPermission(),
                viaPublicLink,
                viaPublicLink ? HistoryAccess.NONE : share.getHistoryAccess().within(share.getPermission()));
    }
}
