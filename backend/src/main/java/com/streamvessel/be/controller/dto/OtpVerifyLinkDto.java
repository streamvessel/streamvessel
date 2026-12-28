package com.streamvessel.be.controller.dto;

import jakarta.validation.constraints.NotBlank;

public record OtpVerifyLinkDto(@NotBlank String token) {}
