package com.streamvessel.be.service;

import org.springframework.http.HttpStatus;
import org.springframework.http.HttpStatusCode;

/**
 * A CloudWatch reading that could not be given, with the sentence the Maintenance page shows. Not a
 * {@code ResponseStatusException}, because Boot's default error body drops its reason.
 */
public class BucketMetricsException extends RuntimeException {

    private final HttpStatus status;

    public BucketMetricsException(HttpStatus status, String message) {
        super(message);
        this.status = status;
    }

    public HttpStatusCode getStatusCode() {
        return status;
    }
}
