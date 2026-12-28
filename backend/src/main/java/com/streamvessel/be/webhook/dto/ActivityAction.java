package com.streamvessel.be.webhook.dto;

import com.fasterxml.jackson.annotation.JsonProperty;

/** What an activity row records. Reveals are recorded because a secret can be shown again. */
public enum ActivityAction {
    @JsonProperty("created")
    CREATED,
    @JsonProperty("updated")
    UPDATED,
    @JsonProperty("paused")
    PAUSED,
    @JsonProperty("resumed")
    RESUMED,
    /** Kept for older rows: the delivery worker records why it turned an automation off. */
    @JsonProperty("disabled")
    DISABLED,
    /** Kept for older rows: approval no longer changes the automation, so nothing writes it now. */
    @JsonProperty("address_approved")
    ADDRESS_APPROVED,
    @JsonProperty("secret_revealed")
    SECRET_REVEALED,
    @JsonProperty("secret_rotated")
    SECRET_ROTATED,
    @JsonProperty("secret_set")
    SECRET_SET,
    @JsonProperty("header_revealed")
    HEADER_REVEALED,
    @JsonProperty("header_set")
    HEADER_SET,
    @JsonProperty("header_cleared")
    HEADER_CLEARED,
    /** The worker found more than 10 000 objects in the folder and stopped checking it. */
    @JsonProperty("too_large")
    TOO_LARGE,
    /** The worker turned the automation off after 3 days of failed checks. */
    @JsonProperty("checks_failed")
    CHECKS_FAILED,
    /** The worker turned the automation off: its share or connection no longer reaches the folder. */
    @JsonProperty("access_lost")
    ACCESS_LOST,
    /** The worker turned the automation off: its target answered 410 Gone. */
    @JsonProperty("target_gone")
    TARGET_GONE,
    /** The worker turned the automation off after 3 days of failed deliveries. */
    @JsonProperty("deliveries_failed")
    DELIVERIES_FAILED
}
