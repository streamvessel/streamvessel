package com.streamvessel.be.assistant.versioning.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import java.util.UUID;

public record VersioningRequestBody(
        @NotNull UUID connectionId,
        @NotBlank @Size(max = 255) String bucket) {}
