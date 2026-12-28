package com.streamvessel.be.publiclink;

import com.streamvessel.be.publiclink.dto.PublicLinkErrorResponse;
import org.springframework.http.HttpHeaders;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;

@RestControllerAdvice(assignableTypes = {PublicLinkController.class, PublicLinkViewController.class})
public class PublicLinkExceptionHandler {

    @ExceptionHandler(PublicLinkException.class)
    public ResponseEntity<PublicLinkErrorResponse> refused(PublicLinkException e) {
        var response = ResponseEntity.status(e.getStatus());
        if (e.getRetryAfterSeconds() > 0) {
            response.header(HttpHeaders.RETRY_AFTER, Long.toString(e.getRetryAfterSeconds()));
        }
        return response.body(new PublicLinkErrorResponse(e.getCode()));
    }
}
