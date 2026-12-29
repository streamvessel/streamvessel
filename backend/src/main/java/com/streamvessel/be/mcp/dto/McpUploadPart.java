package com.streamvessel.be.mcp.dto;

/**
 * One presigned PUT URL and the part number it belongs to.
 *
 * @param eTag the part's ETag, where the storage answers its PUT with none, as Azure does; else null
 */
public record McpUploadPart(int partNumber, String url, String eTag) {}
