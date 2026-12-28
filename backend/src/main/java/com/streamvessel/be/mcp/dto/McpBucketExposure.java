package com.streamvessel.be.mcp.dto;

/**
 * {@code check_bucket_exposure}'s answer — the same reading {@code BucketExposureDto} carries over
 * REST ({@code S3Controller#checkBucketExposure}, backed by {@code BucketExposureService}), plus
 * {@code note}. The controller-layer DTO lives outside {@code mcp.dto}, so the tool cannot return
 * it directly (see {@code McpToolReturnTypeTest}).
 *
 * @param listing an unsigned listing request against the bucket: {@code "public"}, {@code
 *     "private"} or {@code "unknown"}.
 * @param objects an unsigned ranged read of {@code probedKey}: the same three values.
 * @param listingReason present only when {@code listing} is {@code "unknown"} — why it could not
 *     be read as a yes or a no.
 * @param objectsReason present only when {@code objects} is {@code "unknown"}.
 * @param probedKey the key the objects reading asked about; absent when the bucket held nothing to
 *     probe.
 * @param checkedAt an ISO-8601 instant.
 * @param note plain-language summary of both readings the model should relay verbatim.
 */
public record McpBucketExposure(
        String bucket,
        String listing,
        String objects,
        String listingReason,
        String objectsReason,
        String probedKey,
        String checkedAt,
        String note) {}
