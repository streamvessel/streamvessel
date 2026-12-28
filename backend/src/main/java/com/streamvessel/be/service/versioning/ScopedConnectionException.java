package com.streamvessel.be.service.versioning;

/** A change to the whole bucket asked through a connection scoped to a folder in it. Answered 403. */
public class ScopedConnectionException extends RuntimeException {

    public static final String ERROR_CODE = "ScopedConnection";

    public ScopedConnectionException() {
        super("This connection reaches one folder of the bucket, and this setting changes the whole bucket.");
    }
}
