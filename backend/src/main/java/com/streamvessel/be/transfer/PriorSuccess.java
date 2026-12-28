package com.streamvessel.be.transfer;

/**
 * One source key an earlier attempt of the same job recorded as {@link
 * TransferObjectOutcome#SUCCEEDED}.
 *
 * @param sourceRevision on a MOVE, the revision to check the source against before finishing its
 *     delete; null on a COPY
 */
public record PriorSuccess(String sourceKey, long bytes, Boolean serverSide, String sourceRevision) {}
