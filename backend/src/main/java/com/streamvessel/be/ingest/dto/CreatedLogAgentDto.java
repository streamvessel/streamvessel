package com.streamvessel.be.ingest.dto;

/** The only response that carries the secret. */
public record CreatedLogAgentDto(LogAgentDto agent, String clientId, String clientSecret) {

    // The generated toString() would print a working credential.
    @Override
    public String toString() {
        return "CreatedLogAgentDto[agent=" + agent.id() + "]";
    }
}
