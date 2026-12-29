package com.streamvessel.be.mcp.dto;

import java.time.Instant;
import java.util.Map;

/** One old version, read by a HEAD. */
public record McpObjectVersionMetadata(
        String key,
        String versionId,
        Long size,
        String contentType,
        Instant lastModified,
        String etag,
        String storageClass,
        Map<String, String> userMetadata) {}
