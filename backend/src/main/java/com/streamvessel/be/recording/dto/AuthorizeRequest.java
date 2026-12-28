package com.streamvessel.be.recording.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import java.util.UUID;

/** {@code connectionId} reconnects an existing connection instead of creating one. */
public record AuthorizeRequest(
        @NotBlank String kind, @NotBlank @Size(max = 2048) String redirectUri, UUID connectionId) {}
