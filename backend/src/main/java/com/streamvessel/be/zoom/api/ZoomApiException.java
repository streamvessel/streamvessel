package com.streamvessel.be.zoom.api;

import lombok.Getter;

/** Zoom answered with an error status; {@code zoomCode} is its error body's {@code code}, if any. */
@Getter
public class ZoomApiException extends RuntimeException {

    private final int status;
    private final String zoomCode;

    public ZoomApiException(int status, String zoomCode, String message) {
        super(message);
        this.status = status;
        this.zoomCode = zoomCode;
    }

    public ZoomApiException(String message, Throwable cause) {
        super(message, cause);
        this.status = 0;
        this.zoomCode = null;
    }

    /** Zoom's HTTP status; 0 when Zoom never answered. */
    public int status() {
        return status;
    }

    public boolean isUnauthorized() {
        return status == 401;
    }

    public boolean isNotFound() {
        return status == 404;
    }
}
