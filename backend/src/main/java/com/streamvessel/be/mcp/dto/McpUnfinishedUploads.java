package com.streamvessel.be.mcp.dto;

import java.util.List;

/** @param note plain-language summary the model relays to the user verbatim. */
public record McpUnfinishedUploads(List<McpUnfinishedUpload> uploads, boolean truncated, String note) {}
