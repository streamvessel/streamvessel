package com.streamvessel.be.transfer;

/**
 * A job's status with the claim that owns it. A {@code RUNNING} row is a worker's own only while
 * {@code workerId} and {@code attempt} match what it claimed.
 */
public record JobOwnership(TransferStatus status, String workerId, int attempt) {}
