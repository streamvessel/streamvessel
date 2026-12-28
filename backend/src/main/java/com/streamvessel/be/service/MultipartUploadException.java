package com.streamvessel.be.service;

import org.springframework.http.HttpStatusCode;
import org.springframework.web.server.ResponseStatusException;

/**
 * A multipart operation the provider refused for a reason the caller can act on, carrying the S3
 * error code. Raised for a completion S3 rejected because of the client's part data (design
 * section 8: a retryable InvalidPart against a futile EntityTooSmall) and for the Maintenance
 * page's listing and measuring calls, where the status itself is the signal: 403 no permission,
 * 501 not implemented, 400 the caller's own bucket or upload id. Extends ResponseStatusException so
 * that if the dedicated handler were ever removed, this still degrades to the right status
 * instead of a bare 500.
 */
public class MultipartUploadException extends ResponseStatusException {

    private final String s3ErrorCode;

    public MultipartUploadException(HttpStatusCode status, String s3ErrorCode) {
        super(status, s3ErrorCode);
        this.s3ErrorCode = s3ErrorCode;
    }

    public String getS3ErrorCode() {
        return s3ErrorCode;
    }
}
