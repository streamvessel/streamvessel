package com.streamvessel.be.transfer;

public enum TransferStatus {
    QUEUED,
    RUNNING,
    SUCCEEDED,
    /** Some objects moved, some failed. Terminal, and distinct from FAILED for the client's benefit. */
    PARTIAL,
    FAILED,
    /** Asked for, not yet acted on. The only status that crosses the process boundary as a request. */
    CANCELLING,
    CANCELLED;

    public boolean isTerminal() {
        return this == SUCCEEDED || this == PARTIAL || this == FAILED || this == CANCELLED;
    }
}
