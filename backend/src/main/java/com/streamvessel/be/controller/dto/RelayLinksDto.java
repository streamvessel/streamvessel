package com.streamvessel.be.controller.dto;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.streamvessel.be.service.model.RelayLinks;

/**
 * Wire form of {@link RelayLinks}.
 *
 * @param expiresInMinutes how long both links last from signing; null inside a batch, which reports
 *     it once for every relay
 */
public record RelayLinksDto(
        ObjectMetadataDto metadata,
        String sourceUrl,
        UploadLinkDto upload,
        @JsonInclude(JsonInclude.Include.NON_NULL) Integer expiresInMinutes) {

    public static RelayLinksDto of(RelayLinks links, Integer expiresInMinutes) {
        return new RelayLinksDto(
                new ObjectMetadataDto(links.sourceMetadata()),
                links.sourceUrl(),
                links.upload() == null
                        ? null
                        : new UploadLinkDto(
                                links.upload().url(), links.upload().headers(), links.destinationPermission(), null),
                expiresInMinutes);
    }
}
