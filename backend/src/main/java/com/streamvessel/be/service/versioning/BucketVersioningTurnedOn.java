package com.streamvessel.be.service.versioning;

import java.util.UUID;

/** Published when an owner turns a bucket's versioning on. */
public record BucketVersioningTurnedOn(Long ownerUserId, UUID connectionId, String bucket) {}
