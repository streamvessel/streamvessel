package com.streamvessel.be.recording;

import com.streamvessel.be.controller.dto.error.ErrorResponse;
import com.streamvessel.be.recording.oauth.RecordingErrors;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.server.ResponseStatusException;

/**
 * Gives the recordings routes' refusals their reason, which Boot's default error body leaves out.
 * Scoped to these controllers: every reason they and the archive throw was written for the caller.
 */
@RestControllerAdvice(assignableTypes = RecordingController.class)
public class RecordingRouteExceptionHandler {

    @ExceptionHandler(ResponseStatusException.class)
    public ResponseEntity<ErrorResponse> rejected(ResponseStatusException e) {
        return RecordingErrors.rejected(e);
    }
}
