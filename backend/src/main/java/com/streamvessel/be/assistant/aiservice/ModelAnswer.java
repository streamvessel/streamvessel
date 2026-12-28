package com.streamvessel.be.assistant.aiservice;

import java.util.List;

/** What the model answered to one call. {@code text} is empty when it only called tools. */
public record ModelAnswer(String text, List<ToolCall> toolCalls, String model, boolean truncated, TokenUsage usage) {

    public ModelAnswer {
        toolCalls = List.copyOf(toolCalls);
    }

    /** An answer whose service reported no token counts. */
    public ModelAnswer(String text, List<ToolCall> toolCalls, String model, boolean truncated) {
        this(text, toolCalls, model, truncated, TokenUsage.UNREPORTED);
    }

    public ChatTurn.ModelReply asTurn() {
        return new ChatTurn.ModelReply(text, toolCalls);
    }
}
