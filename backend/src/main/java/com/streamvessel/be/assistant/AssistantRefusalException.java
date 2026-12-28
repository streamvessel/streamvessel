package com.streamvessel.be.assistant;

import java.time.Duration;
import org.springframework.http.HttpStatus;

/**
 * A request an assistant route refuses, with the status and {@code errorCode} it answers. One
 * handler turns every one into the same JSON body. {@code retryAfter} is sent as Retry-After when set.
 */
public abstract class AssistantRefusalException extends RuntimeException {

    private final HttpStatus status;
    private final String errorCode;
    private final Duration retryAfter;

    protected AssistantRefusalException(HttpStatus status, String errorCode, String message) {
        this(status, errorCode, message, null);
    }

    protected AssistantRefusalException(HttpStatus status, String errorCode, String message, Duration retryAfter) {
        super(message);
        this.status = status;
        this.errorCode = errorCode;
        this.retryAfter = retryAfter;
    }

    public HttpStatus status() {
        return status;
    }

    public String errorCode() {
        return errorCode;
    }

    public Duration retryAfter() {
        return retryAfter;
    }
}
