package com.streamvessel.be.controller.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

/**
 * Bounded because the endpoint is public and unauthenticated. Neither value is ever logged, and
 * both are compared as opaque strings, so the size caps are there to keep an unbounded body from
 * reaching the hash rather than to describe the format.
 */
public record ClientCodeExchangeDto(
        @NotBlank @Size(max = 512) String code,
        @NotBlank @Size(max = 512) String codeVerifier) {}
