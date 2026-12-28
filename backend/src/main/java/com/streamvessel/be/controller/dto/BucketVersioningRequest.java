package com.streamvessel.be.controller.dto;

import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotNull;

/**
 * Turn a bucket's versioning on or suspend it. {@code expireOldVersionsAfterDays} applies only when
 * turning it on: old versions are removed that many days after they were replaced, or kept until
 * deleted when it is null.
 */
public record BucketVersioningRequest(
        @NotNull Boolean enabled, @Min(1) @Max(3650) Integer expireOldVersionsAfterDays) {}
