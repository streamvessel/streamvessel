package com.streamvessel.be.assistant.aiservice;

import java.util.List;

/** One turn of the conversation sent to the AI service, in neither wire format. */
public sealed interface ChatTurn {

    /** What the user wrote, or a delimited block of data from storage. Always sent as the user's. */
    record UserText(String text) implements ChatTurn {}

    /** What the model answered: text, tool calls, or both. */
    record ModelReply(String text, List<ToolCall> toolCalls) implements ChatTurn {
        public ModelReply {
            toolCalls = List.copyOf(toolCalls);
        }
    }

    /** The result of one tool call. {@code refused} marks a refusal or an error. */
    record ToolOutcome(String toolCallId, String content, boolean refused) implements ChatTurn {}
}
