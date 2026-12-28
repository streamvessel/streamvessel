package com.streamvessel.be.controller.dto;

/** One presigned {@code UploadPart} URL, for the part number the caller asked to sign. */
public record PresignedPartDto(int partNumber, String url) {}
