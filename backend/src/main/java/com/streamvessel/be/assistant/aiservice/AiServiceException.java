package com.streamvessel.be.assistant.aiservice;

/**
 * A call to the AI service that failed. {@code status} and {@code message} are what the AI service
 * said, when it answered; status is null when it never did.
 */
public class AiServiceException extends RuntimeException {

    private final AiServiceErrorCode code;
    private final Integer status;

    public AiServiceException(AiServiceErrorCode code, Integer status, String message) {
        super(message);
        this.code = code;
        this.status = status;
    }

    public AiServiceErrorCode code() {
        return code;
    }

    public Integer status() {
        return status;
    }
}
