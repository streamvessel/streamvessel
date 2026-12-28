package com.streamvessel.be.controller.dto;

/** The id S3 gave a new multipart upload; every later part, completion and abort names it. */
public record MultipartUploadIdDto(String uploadId) {}
