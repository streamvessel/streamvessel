package com.streamvessel.be.ingest;

import lombok.Getter;
import org.springframework.http.HttpStatus;

/**
 * A refusal on {@code /ingest/**}, answered as {@code {error, error_description}} — the OAuth error
 * shape, used for every ingest route so an agent parses one format.
 */
@Getter
public class IngestException extends RuntimeException {

    private final HttpStatus status;
    private final String error;
    /** Seconds, for a 429; null otherwise. */
    private final Long retryAfterSeconds;
    /** A 401 that owes a {@code WWW-Authenticate: Basic} challenge (RFC 6749 §5.2). */
    private final boolean basicChallenge;

    public IngestException(HttpStatus status, String error, String description) {
        this(status, error, description, null, false);
    }

    private IngestException(
            HttpStatus status, String error, String description, Long retryAfterSeconds, boolean basicChallenge) {
        super(description);
        this.status = status;
        this.error = error;
        this.retryAfterSeconds = retryAfterSeconds;
        this.basicChallenge = basicChallenge;
    }

    public static IngestException badRequest(String error, String description) {
        return new IngestException(HttpStatus.BAD_REQUEST, error, description);
    }

    public static IngestException tooManyRequests(long retryAfterSeconds) {
        return new IngestException(
                HttpStatus.TOO_MANY_REQUESTS, "rate_limited", "Too many requests", retryAfterSeconds, false);
    }

    /** §5.2: a 401, with a Basic challenge when the client tried Basic. */
    public static IngestException invalidClient(boolean basicChallenge) {
        return new IngestException(
                HttpStatus.UNAUTHORIZED, "invalid_client", "Client authentication failed", null, basicChallenge);
    }

    public static IngestException invalidToken() {
        return new IngestException(HttpStatus.UNAUTHORIZED, "invalid_token", "A valid svla_ token is required");
    }

    public static IngestException tooManyInstances(int max) {
        return new IngestException(
                HttpStatus.CONFLICT, "too_many_instances", "This agent already reports " + max + " instances");
    }

    public static IngestException agentRevoked() {
        return new IngestException(HttpStatus.FORBIDDEN, "agent_revoked", "This agent has been revoked");
    }

    public static IngestException scopeChanged() {
        return new IngestException(
                HttpStatus.FORBIDDEN, "scope_changed", "The agent's folder is no longer inside its connection's scope");
    }
}
