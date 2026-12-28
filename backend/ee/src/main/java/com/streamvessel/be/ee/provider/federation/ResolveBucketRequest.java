package com.streamvessel.be.ee.provider.federation;

/**
 * A bucket the user clicked in the provider's console.
 *
 * @param prefix the folder the link opens, or null or empty for the bucket root
 */
public record ResolveBucketRequest(String bucket, String prefix) {}
