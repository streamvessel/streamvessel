package com.streamvessel.be.assistant.run;

import com.streamvessel.be.assistant.AssistantRefusalException;
import java.time.Duration;
import org.springframework.http.HttpStatus;

/**
 * A run or test refused: past the user's two runs, past eight in all, or a takeover whose old run
 * did not finish in time. Answered 429 with {@code Retry-After}.
 */
public class AssistantBusyException extends AssistantRefusalException {

    /** A hint for the caps: a run usually ends within this. */
    public static final Duration RETRY_AFTER = Duration.ofSeconds(10);

    public AssistantBusyException(Duration retryAfter) {
        super(
                HttpStatus.TOO_MANY_REQUESTS,
                "AssistantBusy",
                "The assistant is busy. Wait for the current answer, then try again.",
                retryAfter);
    }
}
