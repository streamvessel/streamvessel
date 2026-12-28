package com.streamvessel.be.controller.dto.error;

import lombok.Getter;
import lombok.Setter;

@Getter
@Setter
public class FieldError {
    private String field;
    private String errorCode;

    public static FieldError of(String field, String errorCode) {
        FieldError error = new FieldError();
        error.setField(field);
        error.setErrorCode(errorCode);
        return error;
    }
}
