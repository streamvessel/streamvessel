package com.streamvessel.be.transfer;

/**
 * A checkpoint as the resume path reads it. Without the parts manifest: what landed always comes
 * from the provider's ListParts.
 *
 * @param abandonedUploadIds see {@link TransferJobObjectUpload}; a JSON array, or null
 */
public record StoredCheckpoint(
        String sourceKey,
        String uploadId,
        long partSize,
        String expectedEtag,
        String attributes,
        String abandonedUploadIds) {}
