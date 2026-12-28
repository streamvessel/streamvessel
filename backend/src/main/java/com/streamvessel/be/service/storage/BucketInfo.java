package com.streamvessel.be.service.storage;

import java.util.Date;

/** A storage bucket as returned by {@link StorageGateway#listBuckets()}. */
public record BucketInfo(String name, Date creationDate) {}
