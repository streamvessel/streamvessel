package com.streamvessel.be.transfer;

/** One object to move: where it is, how big, and where it goes. */
public record ObjectCopy(
        String sourceBucket, String sourceKey, long size, String destinationBucket, String destinationKey) {}
