package com.streamvessel.be.mcp.dto;

import java.time.Instant;

/**
 * @param ageDays whole days since {@code startedAt} by the server's clock; null when the provider
 *                sent no start time.
 */
public record McpUnfinishedUpload(String key, String uploadId, Instant startedAt, Long ageDays) {}
