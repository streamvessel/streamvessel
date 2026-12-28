package com.streamvessel.be.webhook.dto;

import com.fasterxml.jackson.annotation.JsonProperty;

/**
 * Who owns the secret and settings. A managed automation was created by the StreamVessel n8n node,
 * which holds its secret and owns its settings; every other one is custom.
 */
public enum AutomationKind {
    @JsonProperty("managed")
    MANAGED,
    @JsonProperty("custom")
    CUSTOM
}
