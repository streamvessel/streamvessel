package com.streamvessel.be.controller.advice;

import com.streamvessel.be.owner.SignUpClosedException;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;

/** 403, not the generic 401 of a wrong code: another code would be refused as well. */
@RestControllerAdvice
public class SignUpClosedAdvice {

    @ExceptionHandler(SignUpClosedException.class)
    public ResponseEntity<Map<String, Object>> handle(SignUpClosedException e) {
        return ResponseEntity.status(HttpStatus.FORBIDDEN)
                .body(Map.of("success", false, "errorCode", SignUpClosedException.ERROR_CODE, "error", e.getMessage()));
    }
}
