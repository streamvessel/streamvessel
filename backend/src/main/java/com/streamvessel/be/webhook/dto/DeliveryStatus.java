package com.streamvessel.be.webhook.dto;

import com.fasterxml.jackson.annotation.JsonProperty;

public enum DeliveryStatus {
    /** Waiting for its next attempt. */
    @JsonProperty("pending")
    PENDING,
    @JsonProperty("delivered")
    DELIVERED,
    /** All 6 attempts failed; this file was not sent. */
    @JsonProperty("dead")
    DEAD
}
