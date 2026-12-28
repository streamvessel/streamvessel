package com.streamvessel.be.service.account;

import lombok.Getter;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

/** A 400 for one field of a connection, answered with that field so the form can mark it. */
@Getter
public class InvalidConnectionFieldException extends ResponseStatusException {

    private final String field;
    private final String errorCode;

    public InvalidConnectionFieldException(String field, String errorCode, String message) {
        super(HttpStatus.BAD_REQUEST, message);
        this.field = field;
        this.errorCode = errorCode;
    }
}
