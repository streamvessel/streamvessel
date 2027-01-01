package com.streamvessel.be.assistant.permission.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import java.util.UUID;

/** A bucket to let the assistant on one AI service read. */
public record BucketPermissionRequest(
        @NotNull UUID aiServiceId,
        @NotNull UUID connectionId,
        @NotBlank @Size(max = 255) String bucket) {}
