package com.streamvessel.be.publiclink.dto;

import java.util.UUID;

/**
 * Where an added link now lives in the visitor's account: a shared connection, listed with
 * {@code GET /api/s3/connections?include=shared}, reaching {@code bucket}/{@code keyPrefix}.
 * {@code owned} when the visitor is the link's owner, whose own connection it already is.
 */
public record AddedPublicLinkDto(UUID connectionId, String bucket, String keyPrefix, boolean owned) {}
