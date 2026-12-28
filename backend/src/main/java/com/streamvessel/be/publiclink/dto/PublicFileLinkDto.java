package com.streamvessel.be.publiclink.dto;

/** A presigned GET for one shared file, which lasts {@code expiresInMinutes} from signing. */
public record PublicFileLinkDto(String url, int expiresInMinutes) {}
