package com.streamvessel.be.mcp.dto;

/** A version or delete marker deleted for good. */
public record McpVersionDeleteResult(String key, String versionId, String note) {}
