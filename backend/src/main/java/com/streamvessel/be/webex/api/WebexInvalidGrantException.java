package com.streamvessel.be.webex.api;

/**
 * Webex's token endpoint refused the code or refresh token with {@code invalid_grant}: it was used,
 * revoked or expired, and no retry with the same value can succeed.
 */
public class WebexInvalidGrantException extends RuntimeException {

    public WebexInvalidGrantException(String message) {
        super(message);
    }
}
