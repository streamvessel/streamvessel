package com.streamvessel.be.mcp.dto;

/**
 * One part the caller has uploaded, as complete_multipart_upload is told about it. An input shape,
 * not an answer: the server never sees a part's bytes, so the ETag the provider returned for each
 * PUT is the only proof it landed.
 */
public record McpCompletedPart(int partNumber, String eTag) {}
