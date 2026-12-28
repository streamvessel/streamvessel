package com.streamvessel.be.service.model;

import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.service.storage.ObjectMeta;
import com.streamvessel.be.service.storage.PresignedPut;

/**
 * What a browser needs to copy one object between two connections itself. {@code upload} is null
 * when the source's attributes cannot be signed into a link; the browser then copies through
 * multipart. Both links last at least {@code expiresInMinutes} from signing.
 */
public record RelayLinks(
        ObjectMeta sourceMetadata,
        String sourceUrl,
        PresignedPut upload,
        SharePermission destinationPermission,
        int expiresInMinutes) {}
