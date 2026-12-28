package com.streamvessel.be.controller.dto;

import com.streamvessel.be.controller.dto.error.ProviderErrorDto;
import com.streamvessel.be.service.storage.BucketVersioning;
import com.streamvessel.be.service.versioning.OldVersionExpiry;

/**
 * What a versioning change did. {@code status} is the bucket's versioning now. {@code provider} is
 * set only when {@code oldVersionExpiry} is {@code FAILED}: versioning is on, but the provider
 * refused the lifecycle rule.
 */
public record BucketVersioningChangeDto(
        BucketVersioning status,
        OldVersionExpiry oldVersionExpiry,
        Integer expireOldVersionsAfterDays,
        ProviderErrorDto provider) {}
