package com.streamvessel.be.mcp.dto;

/** A version or delete marker deleted forever. */
public record McpVersionDeleteResult(String key, String versionId, String note) {}
