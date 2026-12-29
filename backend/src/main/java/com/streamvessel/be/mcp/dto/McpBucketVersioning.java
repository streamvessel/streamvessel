package com.streamvessel.be.mcp.dto;

/**
 * Whether one bucket keeps old versions, and what this key may do with them there.
 *
 * @param status {@code ON}, {@code SUSPENDED}, {@code NEVER_ON} or {@code NOT_SUPPORTED}
 * @param history what this key may do with history at the bucket's root: {@code NONE}, {@code SEE}
 *     or {@code PURGE}; a share can allow more or less in a folder
 */
public record McpBucketVersioning(String bucket, String status, String history, String note) {}
