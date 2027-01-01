package com.streamvessel.be.mcp.dto;

import java.time.Instant;
import java.util.UUID;

/**
 * One side of a comparison, as it was read.
 *
 * @param versionId the version compared, or null for the current file
 * @param size the byte length, or null when the storage reported none and the file was too large to count
 */
public record McpComparedFile(
        UUID connectionId, String bucket, String key, String versionId, Long size, String etag, Instant lastModified) {}
