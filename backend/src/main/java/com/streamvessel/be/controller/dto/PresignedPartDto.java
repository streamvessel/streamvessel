package com.streamvessel.be.controller.dto;

import com.fasterxml.jackson.annotation.JsonInclude;

/** @param eTag the part's ETag where the storage answers its PUT with none, as Azure does; else null */
public record PresignedPartDto(
        int partNumber,
        String url,

        @JsonInclude(JsonInclude.Include.NON_NULL) String eTag) {

    public PresignedPartDto(int partNumber, String url) {
        this(partNumber, url, null);
    }
}
