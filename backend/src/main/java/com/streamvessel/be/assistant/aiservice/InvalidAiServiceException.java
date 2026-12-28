package com.streamvessel.be.assistant.aiservice;

/** An AI service the request describes that cannot be saved; answered 400 on {@code field}. */
public class InvalidAiServiceException extends RuntimeException {

    private final String field;

    public InvalidAiServiceException(String field, String message) {
        super(message);
        this.field = field;
    }

    public String field() {
        return field;
    }
}
