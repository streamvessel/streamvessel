package com.streamvessel.be.mcp.dto;

import java.time.Instant;

/**
 * The version a restore made current.
 *
 * @param versionId the new current version, a copy of {@code restoredFromVersionId}; null where the
 *     provider named none
 * @param replacedVersionId what was current before, which restoring it undoes; null when the file
 *     was deleted, or the restore replaced it and kept no copy
 */
public record McpRestoredVersion(
        String key,
        String versionId,
        String etag,
        Long size,
        Instant lastModified,
        String restoredFromVersionId,
        String replacedVersionId,
        String note) {}
