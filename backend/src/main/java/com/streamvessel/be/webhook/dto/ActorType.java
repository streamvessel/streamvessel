package com.streamvessel.be.webhook.dto;

import com.fasterxml.jackson.annotation.JsonProperty;

/** How a change reached the server: the user's web session, a personal token, or an OAuth grant. */
public enum ActorType {
    @JsonProperty("web")
    WEB,
    @JsonProperty("token")
    TOKEN,
    @JsonProperty("oauth")
    OAUTH
}
