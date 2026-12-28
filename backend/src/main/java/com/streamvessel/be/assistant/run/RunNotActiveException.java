package com.streamvessel.be.assistant.run;

import com.streamvessel.be.assistant.AssistantRefusalException;
import org.springframework.http.HttpStatus;

/** A message sent to a run that has finished, or never ran on that thread. Answered 409. */
public class RunNotActiveException extends AssistantRefusalException {

    public RunNotActiveException() {
        super(
                HttpStatus.CONFLICT,
                "RunNotActive",
                "No answer is in progress on this conversation. Send the message as a new request.");
    }
}
