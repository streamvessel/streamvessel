package com.streamvessel.be.controller.dto;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.streamvessel.be.repository.entity.SharePermission;
import java.util.Map;

/**
 * A presigned single-PUT URL, the headers the PUT must send exactly, and the caller's permission at
 * the key.
 *
 * @param expiresInMinutes how long the URL lasts from signing; null inside a relay, which reports it
 */
public record UploadLinkDto(
        String url,
        Map<String, String> headers,
        SharePermission permission,
        @JsonInclude(JsonInclude.Include.NON_NULL) Integer expiresInMinutes) {}
