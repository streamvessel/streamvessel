package com.streamvessel.be.ingest.dto;

import java.time.Instant;
import java.util.Map;

/** PUT the body to {@code url} with exactly {@code headers}. */
public record UploadResponse(String url, Map<String, String> headers, String key, Instant expiresAt) {}
