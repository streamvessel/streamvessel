package com.streamvessel.be.service.model;

import com.streamvessel.be.service.CorsOutcome;
import com.streamvessel.be.service.CorsStatus;
import com.streamvessel.be.service.storage.ProviderError;
import java.util.List;
import lombok.AccessLevel;
import lombok.Data;
import lombok.RequiredArgsConstructor;

/**
 * What testing a connection found. Two shapes on success, because a scoped connection cannot list
 * buckets at all: an unscoped test answers "which buckets are there", a scoped one answers "is
 * this one bucket/prefix reachable".
 */
@Data
@RequiredArgsConstructor(access = AccessLevel.PRIVATE)
public class ConnectionTestResult {

    public static final String MODE_UNSCOPED = "unscoped";
    public static final String MODE_SCOPED = "scoped";

    private final boolean success;
    private final String mode;
    private final List<Bucket> buckets;
    private final String bucket;
    private final String prefix;
    private final String error;
    /**
     * Which form field the failure belongs to, when the probe knows better than the error code
     * alone does — the same {@code AccessDenied} means "bucket" or "prefix" depending on which
     * call raised it. Null leaves the controller's code-to-field mapping in charge.
     */
    private final String errorField;
    /** A scoped test's one bucket: whether a browser may reach it. An unscoped test carries this per bucket. */
    private final CorsStatus corsStatus;
    /** The provider's reason when {@link #corsStatus} is {@code FAILED}. */
    private final String corsError;
    /** What the provider answered when the test failed on its refusal; null otherwise. */
    private final ProviderError provider;

    public static ConnectionTestResult unscoped(List<Bucket> buckets) {
        return new ConnectionTestResult(true, MODE_UNSCOPED, buckets, null, null, null, null, null, null, null);
    }

    public static ConnectionTestResult scoped(String bucket, String prefix, CorsOutcome cors) {
        return new ConnectionTestResult(
                true, MODE_SCOPED, null, bucket, prefix, null, null, cors.status(), cors.error(), null);
    }

    public static ConnectionTestResult failure(String errorCode) {
        return failure(errorCode, null);
    }

    /** A failure the probe can attribute to a specific field. */
    public static ConnectionTestResult failure(String errorCode, String field) {
        return failure(errorCode, field, null);
    }

    public static ConnectionTestResult failure(String errorCode, String field, ProviderError provider) {
        return new ConnectionTestResult(false, null, null, null, null, errorCode, field, null, null, provider);
    }
}
