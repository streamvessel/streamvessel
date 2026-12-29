package com.streamvessel.be.activity;

public enum ConnectionActivityOutcome {
    /** Written before a purge's storage call; a row left so means the outcome was never learned. */
    ATTEMPTED,
    COMPLETED,
    FAILED
}
