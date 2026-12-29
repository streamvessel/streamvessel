package com.streamvessel.be.mcp.dto;

/**
 * Whether one bucket keeps old versions, and what this key may do with them there.
 *
 * @param status {@code ON}, {@code SUSPENDED}, {@code NEVER_ON}, {@code NOT_SUPPORTED} or
 *     {@code NOT_REPORTED}
 * @param history the most this key may do with history in at least one folder of the bucket:
 *     {@code NONE}, {@code SEE} or {@code PURGE}; a folder can allow less
 */
public record McpBucketVersioning(String bucket, String status, String history, String note) {}
