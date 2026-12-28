package com.streamvessel.be.mcp.dto;

/**
 * One key of create_download_links.
 *
 * @param key    the key as the caller named it
 * @param url    the signed GET URL, or null when this key got none
 * @param reason why there is no URL; null when there is one
 */
public record McpDownloadLinkOutcome(String key, String url, String reason) {}
