package com.streamvessel.be.controller.dto.error;

import java.util.UUID;
import lombok.Getter;
import lombok.Setter;
import org.springframework.http.HttpStatus;

/**
 * {@link ErrorResponse} with the code at the top level as well, so a client can read it either as
 * {@code errorCode} or, as it reads {@code SecretKeyUnreadable}, from {@code fieldErrors[0]}.
 */
@Getter
@Setter
public class CodedErrorResponse extends ErrorResponse {
    private String errorCode;

    /** A refusal whose code is both at the top level and in {@code fieldErrors[0]}, for {@code field}. */
    public static CodedErrorResponse of(
            HttpStatus status, String errorCode, String message, UUID connectionId, String field) {
        CodedErrorResponse body = new CodedErrorResponse();
        body.setHttpStatus(status.value());
        body.setMessage(message);
        body.setErrorCode(errorCode);
        body.setConnectionId(connectionId);
        body.getFieldErrors().add(FieldError.of(field, errorCode));
        return body;
    }
}
