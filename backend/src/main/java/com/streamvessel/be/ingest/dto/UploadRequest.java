package com.streamvessel.be.ingest.dto;

import java.time.Instant;

/** @param sha256 hex SHA-256 of the gzip body; its head names the file */
public record UploadRequest(String instance, Instant startTs, Instant endTs, String sha256) {}
