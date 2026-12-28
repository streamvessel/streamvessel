package com.streamvessel.be.service;

import org.springframework.http.HttpStatusCode;
import org.springframework.web.server.ResponseStatusException;

/**
 * A bucket the caller asked for and could not have, carrying the code the client words its message
 * from: the provider's own S3 error code, or one this service names itself ({@code
 * ScopedConnection}, {@code InvalidBucketName} for a name refused before any request). Extends
 * ResponseStatusException so that without its handler it still degrades to the right status.
 */
public class BucketCreationException extends ResponseStatusException {

    public BucketCreationException(HttpStatusCode status, String s3ErrorCode) {
        super(status, s3ErrorCode);
    }

    public String getS3ErrorCode() {
        return getReason();
    }
}
