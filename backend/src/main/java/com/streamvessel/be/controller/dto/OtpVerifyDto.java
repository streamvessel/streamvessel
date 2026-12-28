package com.streamvessel.be.controller.dto;

import jakarta.validation.constraints.Email;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

/**
 * {@code email} is bounded as in {@link OtpRequestDto}: the endpoint is public, so a raw unbounded
 * value must never reach a log line or a query. {@code code} needs neither — it is never logged,
 * and its only use is a BCrypt comparison.
 */
public record OtpVerifyDto(
        @NotBlank @Email @Size(max = 255) String email,
        @NotBlank String code) {
    public OtpVerifyDto {
        email = email == null ? null : email.trim();
    }
}
