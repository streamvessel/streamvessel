package com.streamvessel.be.recording.oauth;

import com.streamvessel.be.controller.dto.error.CodedErrorResponse;
import com.streamvessel.be.controller.dto.error.ErrorResponse;
import com.streamvessel.be.controller.dto.error.FieldError;
import com.streamvessel.be.recording.CompanyConnectionsOffException;
import com.streamvessel.be.recording.ReauthorizeRequiredException;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.server.ResponseStatusException;

/**
 * The answers a recordings provider's routes give for its failures, shared by its
 * exception handlers. A lost grant is 409 {@code <Provider>Reauthorize}, shaped like the 409
 * {@code SecretKeyUnreadable} plus a top-level {@code errorCode}. The provider's own refusals keep
 * their meaning where the caller can act on it (400, 403, 404, 429) and are a 502 otherwise: the
 * request was fine, the provider was not.
 */
public final class RecordingErrors {

    private RecordingErrors() {}

    /** {@code provider} is the code's prefix and the message's name, e.g. {@code Zoom}. */
    public static ResponseEntity<ErrorResponse> reauthorize(String provider, ReauthorizeRequiredException e) {
        return conflict(
                provider + "Reauthorize",
                provider + " needs you to sign in again to use this connection.",
                e.getConnectionId());
    }

    /** 409 {@code <Provider>CompanyOff}: signing in again would not help, unlike a lost grant. */
    public static ResponseEntity<ErrorResponse> companyOff(CompanyConnectionsOffException e) {
        return conflict(e.getProvider() + "CompanyOff", e.getMessage(), null);
    }

    /** A request the route refused, with the reason it was refused for. */
    public static ResponseEntity<ErrorResponse> rejected(ResponseStatusException e) {
        ErrorResponse body = new ErrorResponse();
        body.setHttpStatus(e.getStatusCode().value());
        body.setMessage(e.getReason());
        return ResponseEntity.status(e.getStatusCode()).body(body);
    }

    /** The answer to the provider's own status ({@code 0} when it never answered). */
    public static ResponseEntity<ErrorResponse> refused(String provider, int providerStatus) {
        HttpStatus status =
                switch (providerStatus) {
                    case 400 -> HttpStatus.BAD_REQUEST;
                    case 403 -> HttpStatus.FORBIDDEN;
                    case 404 -> HttpStatus.NOT_FOUND;
                    case 429 -> HttpStatus.TOO_MANY_REQUESTS;
                    default -> HttpStatus.BAD_GATEWAY;
                };
        boolean unavailable = status == HttpStatus.BAD_GATEWAY;
        CodedErrorResponse body = new CodedErrorResponse();
        body.setHttpStatus(status.value());
        body.setMessage(
                unavailable ? provider + " could not be reached or failed." : provider + " refused the request.");
        String code = provider + (unavailable ? "Unavailable" : "Refused");
        body.setErrorCode(code);
        body.getFieldErrors().add(FieldError.of(null, code));
        return ResponseEntity.status(status).body(body);
    }

    private static ResponseEntity<ErrorResponse> conflict(String errorCode, String message, UUID connectionId) {
        return ResponseEntity.status(HttpStatus.CONFLICT)
                .body(CodedErrorResponse.of(HttpStatus.CONFLICT, errorCode, message, connectionId, "connection"));
    }
}
