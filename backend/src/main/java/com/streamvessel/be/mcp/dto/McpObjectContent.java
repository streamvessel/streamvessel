package com.streamvessel.be.mcp.dto;

/**
 * Result of read_object. Exactly one of {@code content} and {@code downloadUrl} is populated;
 * {@code size} is the object's <em>full</em> byte length, {@code null} when the backend reported
 * none.
 */
public record McpObjectContent(
        String key,
        Long size,
        String contentType,
        String content,
        boolean truncated,
        String downloadUrl,
        String reason) {}
