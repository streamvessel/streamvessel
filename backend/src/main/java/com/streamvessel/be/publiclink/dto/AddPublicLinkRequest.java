package com.streamvessel.be.publiclink.dto;

import jakarta.validation.constraints.NotBlank;

/** The link to add, in the body rather than the path so the token stays out of access logs. */
public record AddPublicLinkRequest(@NotBlank String token) {}
