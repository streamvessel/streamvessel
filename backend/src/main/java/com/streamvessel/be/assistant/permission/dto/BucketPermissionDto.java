package com.streamvessel.be.assistant.permission.dto;

import com.streamvessel.be.assistant.permission.BucketPermission;
import java.time.Instant;
import java.util.UUID;

/** A bucket the assistant on one AI service may read. */
public record BucketPermissionDto(UUID id, UUID aiServiceId, UUID connectionId, String bucket, Instant createdAt) {

    public static BucketPermissionDto of(BucketPermission row) {
        return new BucketPermissionDto(
                row.getId(), row.getAiServiceId(), row.getConnectionId(), row.getBucket(), row.getCreatedAt());
    }
}
