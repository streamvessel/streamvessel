package com.streamvessel.be.webex.api;

import lombok.Getter;

/**
 * Webex answered with an error status; {@code trackingId} is its {@code trackingid} header, which
 * Webex support asks for, if any.
 */
@Getter
public class WebexApiException extends RuntimeException {

    private final int status;
    private final String trackingId;

    public WebexApiException(int status, String trackingId, String message) {
        super(message);
        this.status = status;
        this.trackingId = trackingId;
    }

    public WebexApiException(String message, Throwable cause) {
        super(message, cause);
        this.status = 0;
        this.trackingId = null;
    }

    /** Webex's HTTP status; 0 when Webex never answered. */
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
