package com.streamvessel.be.assistant.run;

import com.streamvessel.be.service.storage.BucketVersioning;

/**
 * A bucket's versioning as the confirm card says it: what the storage answered, or {@code UNKNOWN}
 * when the read failed or the storage will not say. Only the card has {@code UNKNOWN}; the versioning routes answer
 * {@link BucketVersioning} and pass a failure on as the provider's refusal.
 */
public enum ConfirmCardVersioning {
    ON,
    SUSPENDED,
    NEVER_ON,
    NOT_SUPPORTED,
    /** The read failed, for example refused by keys that may change objects but not read bucket settings. */
    UNKNOWN;

    static ConfirmCardVersioning of(BucketVersioning read) {
        return switch (read) {
            case ON -> ON;
            case SUSPENDED -> SUSPENDED;
            case NEVER_ON -> NEVER_ON;
            case NOT_SUPPORTED -> NOT_SUPPORTED;
            case NOT_REPORTED -> UNKNOWN;
        };
    }

    /** Only a state the storage answered as off: a failed read offers nothing the storage may refuse. */
    boolean canBeTurnedOn() {
        return this == NEVER_ON || this == SUSPENDED;
    }
}
