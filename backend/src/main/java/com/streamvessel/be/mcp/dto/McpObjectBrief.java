package com.streamvessel.be.mcp.dto;

import java.time.Instant;

/**
 * What a write tool hands back after a PUT or copy. The controller-layer {@code S3ObjectBrief}
 * lives outside {@code mcp.dto}, so a tool cannot return it directly (see McpToolReturnTypeTest).
 * {@code etag} is the revision write_object made, to pass as ifMatch on the next write; null from
 * the other tools, and from a provider that sent none. {@code ifMatchCheck} is how write_object
 * held its ifMatch ({@code CHECKED_BY_PROVIDER} or {@code CHECKED_BEFORE_WRITE}, the names of
 * {@code IfMatchCheck}); null for a write without one and from the other tools.
 */
public record McpObjectBrief(
        String bucket, String key, Long size, Instant lastModified, String etag, String ifMatchCheck) {}
