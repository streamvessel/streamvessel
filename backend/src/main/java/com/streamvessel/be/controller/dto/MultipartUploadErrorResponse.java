package com.streamvessel.be.controller.dto;

/** Body for a multipart-completion client error (design §8) — carries the S3 error code so the
 *  front end can tell a retryable {@code InvalidPart} from a futile {@code EntityTooSmall}. */
public record MultipartUploadErrorResponse(int status, String error, String s3ErrorCode) {}
