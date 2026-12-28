package com.streamvessel.be.controller.dto;

import jakarta.validation.constraints.NotBlank;

/**
 * Make an old version the current file again, by copying it on top.
 *
 * @param expectedCurrentVersionId the version the caller saw as current; the restore is refused
 *     with 412 {@code WriteConflict} if another is current now. Null skips the check.
 * @param expectedCurrentETag the current file's ETag as the caller saw it, sent as {@code If-Match}
 *     where the provider honours it and compared before the copy elsewhere. Null skips the check.
 */
public record VersionRestoreRequest(
        @NotBlank String key,
        @NotBlank String versionId,
        String expectedCurrentVersionId,
        String expectedCurrentETag) {}
