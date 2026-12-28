package com.streamvessel.be.assistant.tool;

/** What one tool call answered, as text for the model. {@code refused} marks a refusal or an error. */
public record ToolRun(String content, boolean refused) {

    static ToolRun refusal(String message) {
        return new ToolRun(message, true);
    }
}
