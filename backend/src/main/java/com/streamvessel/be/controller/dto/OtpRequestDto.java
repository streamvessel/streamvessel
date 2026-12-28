package com.streamvessel.be.controller.dto;

import jakarta.validation.constraints.Email;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

/** {@code @Size} mirrors the {@code login_challenges.email} column — a clean 400, not a swallowed insert failure. */
public record OtpRequestDto(
        @NotBlank @Email @Size(max = 255) String email) {
    /** Trim before validation: @Email rejects " user@example.com " with a 400 otherwise. */
    public OtpRequestDto {
        email = email == null ? null : email.trim();
    }
}
