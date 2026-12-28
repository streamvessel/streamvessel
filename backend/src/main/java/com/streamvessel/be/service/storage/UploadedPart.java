package com.streamvessel.be.service.storage;

/** One part the provider already holds for an open multipart upload. */
public record UploadedPart(int partNumber, String eTag, long size) {}
