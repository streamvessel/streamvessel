package com.streamvessel.be.ingest.dto;

import com.fasterxml.jackson.annotation.JsonProperty;

/** RFC 6749 §5.1. No refresh token: the agent holds its client credentials and asks again. */
public record TokenResponse(
        @JsonProperty("access_token") String accessToken,
        @JsonProperty("token_type") String tokenType,
        @JsonProperty("expires_in") long expiresIn) {

    @Override
    public String toString() {
        return "TokenResponse[expiresIn=" + expiresIn + "]";
    }
}
