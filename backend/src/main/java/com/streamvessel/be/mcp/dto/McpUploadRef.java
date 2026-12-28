package com.streamvessel.be.mcp.dto;

/** One upload named to abort_unfinished_uploads, as list_multipart_uploads listed it. An input
 *  shape, not an answer. */
public record McpUploadRef(String key, String uploadId) {}
