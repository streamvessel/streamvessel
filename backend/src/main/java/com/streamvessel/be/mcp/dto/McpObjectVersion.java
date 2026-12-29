package com.streamvessel.be.mcp.dto;

import java.time.Instant;

/**
 * One entry in a file's history.
 *
 * @param versionId the literal {@code "null"} for a file written before versioning was on
 * @param latest whether this is what the file shows now; a latest delete marker means it is deleted
 * @param deleteMarker a deletion: no size, ETag or content
 */
public record McpObjectVersion(
        String key,
        String versionId,
        boolean latest,
        boolean deleteMarker,
        Long size,
        Instant lastModified,
        String etag,
        String storageClass) {}
