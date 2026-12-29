package com.streamvessel.be.mcp.dto;

import java.util.List;

/** One page of history, newest first. Pass both markers back for the next page; both are null on the last. */
public record McpObjectVersionListing(
        List<McpObjectVersion> versions,
        List<String> folders,
        String nextKeyMarker,
        String nextVersionIdMarker,
        boolean truncated) {}
