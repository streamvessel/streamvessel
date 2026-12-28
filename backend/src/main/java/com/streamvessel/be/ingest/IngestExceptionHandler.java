package com.streamvessel.be.ingest;

import com.streamvessel.be.provider.federation.FederatedKeysUnavailableException;
import com.streamvessel.be.security.SecretDecryptionException;
import com.streamvessel.be.service.storage.ScopeDeniedException;
import com.streamvessel.be.service.storage.StorageException;
import java.util.Map;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;

/**
 * The {@code {error, error_description}} shape for every agent-facing route. Ordered first, so it
 * answers before the application-wide advice that maps the same storage failures for the web app.
 */
@Order(Ordered.HIGHEST_PRECEDENCE)
@RestControllerAdvice(assignableTypes = {IngestTokenController.class, IngestUploadController.class})
public class IngestExceptionHandler {

    @ExceptionHandler(IngestException.class)
    ResponseEntity<Map<String, String>> refused(IngestException e) {
        ResponseEntity.BodyBuilder response = ResponseEntity.status(e.getStatus());
        if (e.getRetryAfterSeconds() != null) {
            response.header(HttpHeaders.RETRY_AFTER, String.valueOf(e.getRetryAfterSeconds()));
        }
        if (e.isBasicChallenge()) {
            response.header(HttpHeaders.WWW_AUTHENTICATE, "Basic realm=\"ingest\"");
        }
        return response.body(IngestErrors.body(e.getError(), e.getMessage()));
    }

    /** Only the user can fix a stored secret; the agent should stop, not retry. */
    @ExceptionHandler(SecretDecryptionException.class)
    ResponseEntity<Map<String, String>> unreadableSecret(SecretDecryptionException e) {
        return ResponseEntity.status(HttpStatus.CONFLICT)
                .body(IngestErrors.body("connection_unreadable", "The connection's stored secret could not be read"));
    }

    /** A federated connection's keys could not be fetched; retrying the same upload will not help. */
    @ExceptionHandler(FederatedKeysUnavailableException.class)
    ResponseEntity<Map<String, String>> federatedKeysUnavailable(FederatedKeysUnavailableException e) {
        return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE)
                .body(IngestErrors.body(
                        "connection_keys_unavailable",
                        "Keys for the connection could not be fetched from the provider"));
    }

    /** The scoped gateway refusing a key: the agent's folder no longer lies inside its grant. */
    @ExceptionHandler(ScopeDeniedException.class)
    ResponseEntity<Map<String, String>> outOfScope(ScopeDeniedException e) {
        return refused(IngestException.scopeChanged());
    }

    /** Signing reached the provider (an AWS bucket's region lookup) and it failed; worth a retry. */
    @ExceptionHandler(StorageException.class)
    ResponseEntity<Map<String, String>> storage(StorageException e) {
        return ResponseEntity.status(HttpStatus.BAD_GATEWAY)
                .body(IngestErrors.body("storage_unavailable", "The storage provider could not be reached"));
    }

    @ExceptionHandler(HttpMessageNotReadableException.class)
    ResponseEntity<Map<String, String>> unreadable(HttpMessageNotReadableException e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST)
                .body(IngestErrors.body("invalid_request", "The request body could not be read"));
    }
}
