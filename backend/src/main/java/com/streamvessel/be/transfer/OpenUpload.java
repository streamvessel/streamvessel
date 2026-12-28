package com.streamvessel.be.transfer;

/**
 * One checkpoint as terminal cleanup reads it, without the parts manifest.
 *
 * @param abandonedUploadIds see {@link TransferJobObjectUpload}; a JSON array, or null
 */
public record OpenUpload(String sourceKey, String destinationKey, String uploadId, String abandonedUploadIds) {}
