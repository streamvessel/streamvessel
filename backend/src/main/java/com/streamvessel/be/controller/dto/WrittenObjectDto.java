package com.streamvessel.be.controller.dto;

import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.service.storage.IfMatchCheck;
import java.util.Date;

/**
 * What a write through the backend answers: the {@link S3ObjectBrief} fields plus the ETag the
 * provider gave the object written, exactly as sent (quotes included), or null when it sent none.
 * A client sends that ETag back as {@code If-Match} on its next write. Apart from
 * {@code S3ObjectBrief} so that listing rows do not carry an always-null field.
 *
 * {@code ifMatchCheck} says how the write's {@code If-Match} was held, and is null for a write
 * without one. {@link IfMatchCheck#CHECKED_BEFORE_WRITE} is the one to warn about: the provider is
 * not known to honour the header, so a change made in the moment before the write is overwritten.
 */
public record WrittenObjectDto(
        String bucket,
        String key,
        Long size,
        Date lastModified,
        SharePermission permission,
        String etag,
        IfMatchCheck ifMatchCheck) {}
