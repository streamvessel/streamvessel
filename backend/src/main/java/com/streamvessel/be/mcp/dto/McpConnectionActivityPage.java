package com.streamvessel.be.mcp.dto;

import java.util.List;

/** One page of a connection's activity, newest first; pass {@code nextBefore} back as {@code before}. */
public record McpConnectionActivityPage(List<McpConnectionActivityEntry> entries, Long nextBefore) {}
