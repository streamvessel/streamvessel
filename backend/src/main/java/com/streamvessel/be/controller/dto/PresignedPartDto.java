package com.streamvessel.be.controller.dto;

import com.fasterxml.jackson.annotation.JsonInclude;

/**
 * One presigned {@code UploadPart} URL, for the part number the caller asked to sign.
 *
 * @param eTag what to report for the part when the storage answers its PUT with no ETag, as Azure
 *     does; absent where the storage's own answer is the one to report
 */
public record PresignedPartDto(
        int partNumber,
        String url,

        @JsonInclude(JsonInclude.Include.NON_NULL) String eTag) {

    public PresignedPartDto(int partNumber, String url) {
        this(partNumber, url, null);
    }
}
