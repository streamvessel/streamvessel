package com.streamvessel.be.mcp.dto;

/** One presigned PUT URL and the part number it belongs to. */
public record McpUploadPart(int partNumber, String url) {}
