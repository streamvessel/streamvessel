package com.streamvessel.be.publiclink.dto;

import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import java.util.UUID;

/**
 * @param key           the file's key, or the folder's prefix; empty with {@code folder} is the whole bucket
 * @param expiresInDays null for a link that lives until revoked
 * @param password      null or blank for a link without one
 */
public record CreatePublicLinkRequest(
        @NotNull UUID connectionId,
        @NotBlank String bucket,
        @NotNull @Size(max = 1024) String key,
        boolean folder,
        @Min(1) @Max(365) Integer expiresInDays,
        @Size(max = 128) String password) {}
