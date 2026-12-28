package com.streamvessel.be.controller.dto;

/** Body for a refused bucket creation; the front end words its message from {@code s3ErrorCode}. */
public record BucketCreationErrorResponse(int status, String error, String s3ErrorCode) {}
