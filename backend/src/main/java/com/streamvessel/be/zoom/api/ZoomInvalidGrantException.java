package com.streamvessel.be.zoom.api;

/**
 * Zoom's token endpoint refused the code or refresh token with {@code invalid_grant}: it was used,
 * revoked or expired, and no retry with the same value can succeed.
 */
public class ZoomInvalidGrantException extends RuntimeException {

    public ZoomInvalidGrantException(String message) {
        super(message);
    }
}
