package com.streamvessel.be.mcp.dto;

import java.util.Map;

/**
 * A presigned PUT and the headers signed into it. The uploader must send every one of them
 * unchanged, or the storage rejects the signature; empty when nothing but the host was signed.
 */
public record McpUploadLink(String url, int expiresInMinutes, Map<String, String> headers) {}
