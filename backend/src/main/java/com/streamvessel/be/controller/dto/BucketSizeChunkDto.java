package com.streamvessel.be.controller.dto;

/**
 * One bounded piece of a bucket count. {@code nextToken} is null when the listing ended, which is
 * what the caller reads as "done" — however few objects this chunk counted.
 *
 * @param restarted the continuation token handed in was refused and the count began again from the
 *     beginning, so the caller must drop whatever it had accumulated
 */
public record BucketSizeChunkDto(String bucket, long bytes, int objects, String nextToken, boolean restarted) {}
