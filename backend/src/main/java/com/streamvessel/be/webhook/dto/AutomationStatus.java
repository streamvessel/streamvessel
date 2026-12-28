package com.streamvessel.be.webhook.dto;

import com.fasterxml.jackson.annotation.JsonProperty;
import java.util.Set;

/**
 * Only {@code ACTIVE} and {@code FAILING} are checked. {@code FAILING} still sends: it is
 * {@code ACTIVE} with deliveries failing since {@code failingSince}.
 */
public enum AutomationStatus {
    @JsonProperty("active")
    ACTIVE,
    /** Paused by the user or a token; resumed the same way. */
    @JsonProperty("paused")
    PAUSED,
    /**
     * Its target host is not approved; nothing is checked or sent until the user approves it. Never
     * stored: shown whenever the host isn't approved, over the automation's own status.
     */
    @JsonProperty("pending_approval")
    PENDING_APPROVAL,
    @JsonProperty("failing")
    FAILING,
    /** The folder holds more than 10 000 objects, so checks stopped. */
    @JsonProperty("too_large")
    TOO_LARGE,
    /**
     * Turned off: deliveries or checks failed for 3 days, or its share or connection no longer
     * reaches the folder.
     */
    @JsonProperty("disabled")
    DISABLED;

    public static final Set<AutomationStatus> CHECKED = Set.of(ACTIVE, FAILING);

    public boolean isChecked() {
        return CHECKED.contains(this);
    }
}
