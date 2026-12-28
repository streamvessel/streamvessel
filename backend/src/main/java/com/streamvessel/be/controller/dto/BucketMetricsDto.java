package com.streamvessel.be.controller.dto;

/**
 * Amazon's own published figure for a bucket, read from CloudWatch rather than counted — the
 * cheap side of the bucket-size feature, {@code BucketSizeChunkDto}'s bounded count being the
 * other. This is a single snapshot, not a chunk: there is no {@code nextToken} and no
 * {@code restarted}, and the numbers are Amazon's own, not ones this backend counted.
 *
 * @param bytes summed across every storage-class {@code BucketSizeBytes} query that came back
 *     with a datapoint (see {@code BucketMetricsService}'s storage-type list)
 * @param objects the bucket's {@code NumberOfObjects}/{@code AllStorageTypes} datapoint, read
 *     directly rather than summed — it is the metric's only valid dimension
 * @param reportedAt ISO-8601 instant of the newest datapoint this reading drew from. Daily
 *     metrics carry a 24-48h delivery lag, so this is deliberately not "now".
 */
public record BucketMetricsDto(String bucket, long bytes, long objects, String reportedAt) {}
