package com.streamvessel.be.webhook.dto;

import com.fasterxml.jackson.annotation.JsonProperty;

/** The client that manages an automation. Only the n8n node exists so far. */
public enum ManagedBy {
    @JsonProperty("n8n")
    N8N
}
