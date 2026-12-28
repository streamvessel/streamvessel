package com.streamvessel.be.mcp.dto;

import java.util.List;

/**
 * One page of a listing.
 *
 * @param nextPageToken pass back as {@code pageToken} to continue; null when exhausted.
 */
public record McpObjectListing(
        List<McpObjectEntry> objects, List<String> folders, String nextPageToken, boolean truncated) {}
