package com.streamvessel.be.assistant.aiservice;

import com.streamvessel.be.assistant.AssistantRefusalException;
import org.springframework.http.HttpStatus;

/** The user has no AI service to run the assistant with. Answered 400 {@code AiServiceRequired}. */
public class AiServiceRequiredException extends AssistantRefusalException {

    public AiServiceRequiredException() {
        super(HttpStatus.BAD_REQUEST, "AiServiceRequired", "Add an AI service before using the assistant.");
    }
}
