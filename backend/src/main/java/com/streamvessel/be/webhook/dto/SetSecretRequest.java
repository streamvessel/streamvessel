package com.streamvessel.be.webhook.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;

/**
 * The user's own signing secret, in Standard Webhooks form ({@code whsec_} and base64). It replaces
 * the current one at once, with no overlap.
 */
public record SetSecretRequest(
        @NotBlank @Size(min = Limits.SECRET_MIN, max = Limits.SECRET_MAX) @Pattern(regexp = Limits.SECRET_FORMAT)
        String secret) {}
