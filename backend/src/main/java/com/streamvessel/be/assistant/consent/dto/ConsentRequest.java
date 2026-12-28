package com.streamvessel.be.assistant.consent.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import java.util.UUID;

/** Consent for one bucket, from the card {@code confirmationId} names. */
public record ConsentRequest(
        @NotBlank String confirmationId,
        @NotNull UUID connectionId,
        @NotBlank @Size(max = 255) String bucket) {}
