package com.streamvessel.be.controller.dto;

import jakarta.validation.constraints.NotBlank;
import lombok.Data;

@Data
public class MoveCopyObjectRequest {
    @NotBlank
    private String sourceBucket;

    private String sourceKey;

    @NotBlank
    private String destinationBucket;

    private String destinationKey;
    private boolean deleteAfterCopy;
}
