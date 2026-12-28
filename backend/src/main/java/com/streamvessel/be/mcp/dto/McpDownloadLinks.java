package com.streamvessel.be.mcp.dto;

import java.util.List;

/**
 * Outcome of create_download_links, one entry per distinct key named, in the order given.
 *
 * @param expiresInMinutes the lifetime every URL in this answer actually got
 * @param created          entries that carry a URL
 * @param failed           entries that carry a reason instead
 * @param note             plain-language summary the model relays verbatim
 */
public record McpDownloadLinks(
        List<McpDownloadLinkOutcome> links, int expiresInMinutes, int created, int failed, String note) {}
