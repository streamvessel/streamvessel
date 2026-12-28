package com.streamvessel.be.assistant.run;

import com.streamvessel.be.assistant.AssistantRefusalException;
import org.springframework.http.HttpStatus;

/** A queued message without its id or text, or past their caps. Answered 400 {@code InvalidQueuedMessage}. */
public class InvalidQueuedMessageException extends AssistantRefusalException {

    public InvalidQueuedMessageException() {
        super(
                HttpStatus.BAD_REQUEST,
                "InvalidQueuedMessage",
                "A queued message needs a messageId of at most 200 characters and content of at most 20000.");
    }
}
