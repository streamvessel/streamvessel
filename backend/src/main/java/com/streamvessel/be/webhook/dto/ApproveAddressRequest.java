package com.streamvessel.be.webhook.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

/**
 * {@code POST /api/webhooks/addresses}, web session only. {@code confirmation} is the host as the
 * user typed it; unless it equals {@code host} (case-insensitive) the request fails with
 * {@code ConfirmationMismatch}.
 */
public record ApproveAddressRequest(
        @NotBlank @Size(max = 260) String host,
        @NotBlank @Size(max = 260) String confirmation) {}
