package com.streamvessel.be.mcp.dto;

/**
 * One old version's text, or a download URL when it is binary or too large to inline.
 *
 * @param truncated whether {@code content} stops before the version does
 */
public record McpObjectVersionContent(
        String key,
        String versionId,
        Long size,
        String contentType,
        String content,
        boolean truncated,
        String url,
        String note) {}
