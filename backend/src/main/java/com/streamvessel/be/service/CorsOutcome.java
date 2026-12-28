package com.streamvessel.be.service;

import com.streamvessel.be.service.storage.ProviderError;

/**
 * Per-bucket result of a CORS operation: which bucket, the {@link CorsStatus}, and for
 * {@link CorsStatus#FAILED} the provider error code or reason and the provider's answer when it gave
 * one ({@code null} otherwise).
 */
public record CorsOutcome(String bucket, CorsStatus status, String error, ProviderError provider) {

    public static CorsOutcome of(String bucket, CorsStatus status) {
        return new CorsOutcome(bucket, status, null, null);
    }

    /** The same outcome for another bucket, where one setting covers both. */
    public CorsOutcome forBucket(String otherBucket) {
        return new CorsOutcome(otherBucket, status, error, provider);
    }

    public static CorsOutcome failed(String bucket, String error) {
        return failed(bucket, error, null);
    }

    public static CorsOutcome failed(String bucket, String error, ProviderError provider) {
        return new CorsOutcome(bucket, CorsStatus.FAILED, error, provider);
    }
}
