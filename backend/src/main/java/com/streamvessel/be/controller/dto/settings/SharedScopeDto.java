package com.streamvessel.be.controller.dto.settings;

import com.streamvessel.be.repository.entity.ConnectionShareEntity;
import com.streamvessel.be.repository.entity.SharePermission;
import java.util.UUID;

/**
 * One scope of a shared connection. An empty {@code bucket} means every bucket on the connection;
 * an empty {@code keyPrefix} means the whole bucket. {@code viaPublicLink}: the recipient added
 * it from a public link, and it ends with that link.
 */
public record SharedScopeDto(
        UUID shareId, String bucket, String keyPrefix, SharePermission permission, boolean viaPublicLink) {

    public static SharedScopeDto fromEntity(ConnectionShareEntity share) {
        return new SharedScopeDto(
                share.getId(),
                share.getBucket(),
                share.getKeyPrefix(),
                share.getPermission(),
                share.getPublicLinkId() != null);
    }
}
