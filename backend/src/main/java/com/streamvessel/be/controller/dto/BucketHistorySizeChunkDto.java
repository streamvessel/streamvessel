package com.streamvessel.be.controller.dto;

/**
 * One bounded piece of a walk over a bucket's history. The two next-markers are null when the walk
 * ended, which the caller reads as "done", however little this chunk counted.
 *
 * @param noncurrentBytes the bytes of the old versions in this chunk: what history costs beyond the files as they are now
 * @param noncurrentVersions the old versions in this chunk, delete markers not counted
 * @param deleteMarkers the delete markers in this chunk, the latest ones (deleted files) included
 * @param entries every entry this chunk listed, current versions included
 */
public record BucketHistorySizeChunkDto(
        String bucket,
        long noncurrentBytes,
        int noncurrentVersions,
        int deleteMarkers,
        int entries,
        String nextKeyMarker,
        String nextVersionIdMarker) {}
