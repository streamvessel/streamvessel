package com.streamvessel.be.recording.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

public record CompleteRequest(
        @NotBlank @Size(max = 4096) String code,
        @NotBlank @Size(max = 8192) String state,
        @Size(max = 255) String connectionName) {}
