package com.streamvessel.be.recording;

import com.streamvessel.be.controller.dto.error.ErrorResponse;
import com.streamvessel.be.recording.oauth.RecordingErrors;
import com.streamvessel.be.webex.WebexReauthorizeException;
import com.streamvessel.be.webex.api.WebexApiException;
import com.streamvessel.be.zoom.ZoomReauthorizeException;
import com.streamvessel.be.zoom.api.ZoomApiException;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;

/** Answers a recordings provider's failures the way {@link RecordingErrors} says, on every route. */
@Slf4j
@RestControllerAdvice
public class RecordingProviderExceptionHandler {

    private static final String ZOOM = "Zoom";
    private static final String WEBEX = "Webex";

    @ExceptionHandler(ZoomReauthorizeException.class)
    public ResponseEntity<ErrorResponse> reauthorize(ZoomReauthorizeException e) {
        return RecordingErrors.reauthorize(ZOOM, e);
    }

    @ExceptionHandler(WebexReauthorizeException.class)
    public ResponseEntity<ErrorResponse> reauthorize(WebexReauthorizeException e) {
        return RecordingErrors.reauthorize(WEBEX, e);
    }

    @ExceptionHandler(CompanyConnectionsOffException.class)
    public ResponseEntity<ErrorResponse> companyOff(CompanyConnectionsOffException e) {
        return RecordingErrors.companyOff(e);
    }

    @ExceptionHandler(ZoomApiException.class)
    public ResponseEntity<ErrorResponse> refused(ZoomApiException e) {
        log.warn("Zoom call failed: status={} code={} {}", e.getStatus(), e.getZoomCode(), e.getMessage());
        return RecordingErrors.refused(ZOOM, e.getStatus());
    }

    @ExceptionHandler(WebexApiException.class)
    public ResponseEntity<ErrorResponse> refused(WebexApiException e) {
        log.warn("Webex call failed: status={} tracking={} {}", e.getStatus(), e.getTrackingId(), e.getMessage());
        return RecordingErrors.refused(WEBEX, e.getStatus());
    }
}
