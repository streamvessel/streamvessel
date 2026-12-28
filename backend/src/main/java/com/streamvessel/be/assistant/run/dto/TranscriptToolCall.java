package com.streamvessel.be.assistant.run.dto;

/** An AG-UI tool call: always {@code type: function}, its arguments as JSON text. */
public record TranscriptToolCall(String id, String type, TranscriptFunctionCall function) {

    public static TranscriptToolCall of(String id, String name, String arguments) {
        return new TranscriptToolCall(id, "function", new TranscriptFunctionCall(name, arguments));
    }

    public record TranscriptFunctionCall(String name, String arguments) {}
}
