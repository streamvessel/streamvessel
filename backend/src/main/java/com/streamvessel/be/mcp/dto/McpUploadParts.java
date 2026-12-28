package com.streamvessel.be.mcp.dto;

import java.util.List;

/**
 * Outcome of presign_upload_parts.
 *
 * @param expiresInMinutes what these URLs actually got, which may be less than was asked for. A part
 *                         URL that expires costs another presign, never a re-upload of what already
 *                         landed.
 */
public record McpUploadParts(List<McpUploadPart> parts, int expiresInMinutes, String note) {}
