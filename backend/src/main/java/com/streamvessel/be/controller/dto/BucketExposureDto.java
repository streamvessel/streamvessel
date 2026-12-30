package com.streamvessel.be.controller.dto;

import com.fasterxml.jackson.annotation.JsonInclude;

/**
 * What an anonymous caller can read from one bucket — the same reading the frontend decodes. The
 * field names and verdict/reason strings mirror {@code BucketExposure} in the web app's {@code
 * service/dto/bucket-exposure.ts} exactly; drift between them is a bug.
 *
 * @param listing an unsigned listing request: {@code "public"}, {@code "private"} or {@code
 *     "unknown"}.
 * @param objects an unsigned ranged read of {@code probedKey}: the same three values.
 * @param listingReason absent unless {@code listing} is {@code "unknown"} — why it could not be
 *     read as a yes or a no.
 * @param objectsReason absent unless {@code objects} is {@code "unknown"}.
 * @param probedKey the key the objects reading asked about; absent when the bucket held nothing
 *     to probe.
 * @param checkedAt an ISO-8601 instant.
 */
@JsonInclude(JsonInclude.Include.NON_NULL)
public record BucketExposureDto(
        String bucket,
        String listing,
        String objects,
        String listingReason,
        String objectsReason,
        String probedKey,
        String checkedAt) {

    /** Public when either reading is public. Not a bean getter, so it is not sent. */
    public boolean readableByAnyone() {
        return "public".equals(listing) || "public".equals(objects);
    }

    /** Private only when both readings are private. */
    public boolean refusedBothProbes() {
        return "private".equals(listing) && "private".equals(objects);
    }
}
