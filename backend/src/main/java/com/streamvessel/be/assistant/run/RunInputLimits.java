package com.streamvessel.be.assistant.run;

import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

/**
 * What a run's input must hold, and how much of it, checked before the stream starts so a refusal
 * is an ordinary 400. The caps bound what a run keeps in memory and sends to the AI service.
 */
final class RunInputLimits {

    static final int MAX_MESSAGE_CHARS = 20_000;
    static final int MAX_MESSAGES = 1000;
    static final int MAX_THREAD_ID_CHARS = 200;
    static final int MAX_SELECTED_KEYS = 100;
    static final int MAX_KEY_CHARS = 1024;
    static final int MAX_BUCKET_CHARS = 255;

    private RunInputLimits() {}

    static void require(RunAgentInput input) {
        boolean wellFormed = input != null
                && input.threadId() != null
                && !input.threadId().isBlank()
                && input.threadId().length() <= MAX_THREAD_ID_CHARS
                && input.runId() != null
                && input.messages() != null
                && !input.messages().isEmpty()
                && input.forwardedProps() != null
                && input.forwardedProps().explorer() != null
                && input.forwardedProps().explorer().connectionId() != null
                && input.forwardedProps().explorer().bucket() != null;
        if (!wellFormed) {
            throw new ResponseStatusException(
                    HttpStatus.BAD_REQUEST, "threadId, runId, messages and forwardedProps.explorer are required");
        }
        RunAgentInput.ExplorerView view = input.forwardedProps().explorer();
        boolean withinLimits = input.messages().size() <= MAX_MESSAGES
                && view.bucket().length() <= MAX_BUCKET_CHARS
                && view.prefix().length() <= MAX_KEY_CHARS
                && view.selectedKeys().size() <= MAX_SELECTED_KEYS
                && view.selectedKeys().stream().allMatch(key -> key.length() <= MAX_KEY_CHARS);
        if (!withinLimits) {
            throw new ResponseStatusException(
                    HttpStatus.BAD_REQUEST,
                    "At most " + MAX_MESSAGES + " messages and " + MAX_SELECTED_KEYS + " selected keys; a key or"
                            + " prefix up to " + MAX_KEY_CHARS + " characters, a bucket up to " + MAX_BUCKET_CHARS);
        }
        var last = input.messages().getLast();
        String role = last.path("role").asString("");
        if (role.equals("user")) {
            if (last.path("content").asString("").length() > MAX_MESSAGE_CHARS) {
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "The message is too long");
            }
        } else if (!role.equals("tool")) {
            throw new ResponseStatusException(
                    HttpStatus.BAD_REQUEST, "The last message must be the user's, or the answer to confirm_change");
        }
    }
}
