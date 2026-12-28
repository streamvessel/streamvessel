package com.streamvessel.be.controller.dto;

import com.fasterxml.jackson.annotation.JsonProperty;
import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.service.model.StorageItem;
import java.time.Instant;

/**
 * {@code GET /api/s3/connections/{id}/item}: missing and folder are answers, never a 404, so a
 * client can tell "nothing there" from a backend without the route. {@code permission} is the
 * caller's level at the key, as a listing stamps it, and for nothing there the level a write there
 * would have; null means browse-only.
 */
public record StorageItemDto(
        boolean exists,
        @JsonProperty("isFolder") boolean isFolder,
        Long size,
        String etag,
        Instant lastModified,
        String contentType,
        SharePermission permission) {

    public static StorageItemDto of(StorageItem item) {
        return new StorageItemDto(
                item.exists(),
                item.folder(),
                item.size(),
                item.etag(),
                item.lastModified(),
                item.contentType(),
                item.permission());
    }
}
