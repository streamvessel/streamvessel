package com.streamvessel.be.service.comparison;

/** Every diff thread is busy and the queue is full; the caller should wait a moment and retry. */
public class DiffPoolFullException extends RuntimeException {

    public DiffPoolFullException() {
        super("Every diff thread is busy", null, false, false);
    }
}
