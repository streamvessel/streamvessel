package com.streamvessel.be.assistant.versioning;

import com.streamvessel.be.assistant.AssistantRefusalException;
import org.springframework.http.HttpStatus;

/** The owner was asked 20 times today. Answered 429 {@code TooManyVersioningRequests}. */
public class TooManyVersioningRequestsException extends AssistantRefusalException {

    public TooManyVersioningRequestsException() {
        super(
                HttpStatus.TOO_MANY_REQUESTS,
                "TooManyVersioningRequests",
                "The owner has been asked many times today. Try again tomorrow.");
    }
}
