package com.streamvessel.be.mcp.dto;

import java.util.List;

/**
 * One page of history, newest first. Pass both markers back for the next page; both are null on the last.
 *
 * @param note on Azure, what the list cannot show; null on S3
 */
public record McpObjectVersionListing(
        List<McpObjectVersion> versions,
        List<String> folders,
        String nextKeyMarker,
        String nextVersionIdMarker,
        boolean truncated,
        String note) {}
