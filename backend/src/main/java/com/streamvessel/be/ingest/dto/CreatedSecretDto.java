package com.streamvessel.be.ingest.dto;

/** The only response that carries this secret. */
public record CreatedSecretDto(LogAgentSecretDto secret, String clientSecret) {

    @Override
    public String toString() {
        return "CreatedSecretDto[secret=" + secret.id() + "]";
    }
}
