package com.streamvessel.be.controller;

import com.streamvessel.be.controller.dto.ShareErrorResponse;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.server.ResponseStatusException;

/**
 * Gives a refused grant its reason, which Boot's default error body leaves out. Only for {@link
 * ConnectionShareController}: every reason it and {@code ConnectionShareService} give was written for
 * the caller, and their 404s read the same whether the row is missing or another user's. Other
 * controllers throw {@link ResponseStatusException} with reasons that were not, so do not widen it.
 */
@RestControllerAdvice(assignableTypes = ConnectionShareController.class)
public class ConnectionShareExceptionHandler {

    @ExceptionHandler(ResponseStatusException.class)
    public ResponseEntity<ShareErrorResponse> handle(ResponseStatusException e) {
        HttpStatus status = HttpStatus.valueOf(e.getStatusCode().value());
        return ResponseEntity.status(status)
                .body(new ShareErrorResponse(status.value(), status.getReasonPhrase(), e.getReason()));
    }
}
