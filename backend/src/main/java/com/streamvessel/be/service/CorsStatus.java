package com.streamvessel.be.service;

/**
 * Outcome of a per-bucket CORS operation ({@link CorsService#setCors} / {@link CorsService#checkCors}).
 *
 * <p>{@link #CONFIGURED} and {@link #NOT_SUPPORTED} both mean the browser can talk to the bucket
 * (the latter because a provider without a CORS API accepts all origins by default); everything
 * else means presigned-URL browser uploads may be blocked.
 */
public enum CorsStatus {
    /** The CORS rule is set (write) or present (check) for the origin. */
    CONFIGURED,
    /** No matching CORS rule exists for the origin (check path only). */
    NOT_CONFIGURED,
    /** The provider does not implement the CORS API (HTTP 501) — it allows all origins by default. */
    NOT_SUPPORTED,
    /** A genuine failure — permission denied, network error, wrong endpoint. See the outcome's reason. */
    FAILED,
    /** No browser origin was supplied, so there was nothing to configure (write path only). */
    SKIPPED,
    /**
     * A federated connection: the storage provider sets CORS for the web app's origins, so Stream
     * Vessel neither writes nor reads it.
     */
    PROVIDER_MANAGED;

    /** True when the browser can reach the bucket directly — i.e. CORS is configured or not needed. */
    public boolean isCorsEffective() {
        return this == CONFIGURED || this == NOT_SUPPORTED || this == PROVIDER_MANAGED;
    }
}
