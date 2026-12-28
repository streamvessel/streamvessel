package com.streamvessel.be.mcp.dto;

/**
 * {@code measure_bucket}'s answer — the same reading {@code BucketSizeChunkDto} carries over REST
 * ({@code S3Controller#measureBucketChunk}, backed by {@code S3Service#measureBucketChunk}), plus
 * {@code note}. The controller-layer DTO lives outside {@code mcp.dto}, so the tool cannot return
 * it directly (see {@code McpToolReturnTypeTest}).
 *
 * @param bytes this chunk's objects, summed — counted so far, never a bound: an object deleted
 *     between calls can push a running total above the bucket's true size, one inserted before the
 *     resume position can push it below.
 * @param objects how many objects this chunk counted.
 * @param nextToken the position to pass back as {@code continuationToken} to keep counting; null
 *     means the listing ended, however few objects this chunk counted.
 * @param restarted the {@code continuationToken} given was refused and the count began again from
 *     the beginning — whatever the caller had accumulated from earlier calls must be dropped.
 * @param note plain-language summary of this chunk the model should relay verbatim.
 */
public record McpBucketSize(String bucket, long bytes, int objects, String nextToken, boolean restarted, String note) {}
