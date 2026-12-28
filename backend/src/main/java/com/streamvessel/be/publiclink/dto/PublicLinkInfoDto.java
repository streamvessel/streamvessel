package com.streamvessel.be.publiclink.dto;

import java.time.Instant;

/**
 * What a visitor learns about a link. While a password is required and not yet given, only
 * {@code passwordRequired} and {@code expiresAt} are filled: the name stays behind the password.
 */
public record PublicLinkInfoDto(
        String name, boolean folder, Long size, Instant lastModified, Instant expiresAt, boolean passwordRequired) {}
