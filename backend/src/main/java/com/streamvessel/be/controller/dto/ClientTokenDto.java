package com.streamvessel.be.controller.dto;

import java.time.Instant;
import java.util.Map;

public record ClientTokenDto(String token, Instant expiresAt, Map<String, String> user) {}
