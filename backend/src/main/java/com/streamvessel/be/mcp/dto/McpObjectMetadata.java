package com.streamvessel.be.mcp.dto;

import com.fasterxml.jackson.annotation.JsonProperty;
import java.time.Instant;
import java.util.List;
import java.util.Map;

/**
 * Result of get_object_metadata and set_object_metadata. {@code exists} false is the answer for a
 * key with nothing there, and {@code isFolder} for a key that only prefixes other keys; both leave
 * every object field null. {@code size} is {@code null} when the backend reported no length — the
 * same unknown, spelt the same way, as {@link McpObjectContent#size()}; 0 would claim an empty
 * object. {@code etag} names the revision read; write_object takes it as {@code ifMatch}.
 * {@code allowed} is what this call may do there, as on {@link McpConnection}: the operations both
 * the token's file permissions and the connection's or share's level allow, and for a missing key
 * what a write there could do; null means the caller may only browse through.
 */
public record McpObjectMetadata(
        String key,
        boolean exists,
        @JsonProperty("isFolder") boolean isFolder,
        Long size,
        String contentType,
        Instant lastModified,
        String etag,
        String storageClass,
        Map<String, String> userMetadata,
        List<String> allowed) {}
