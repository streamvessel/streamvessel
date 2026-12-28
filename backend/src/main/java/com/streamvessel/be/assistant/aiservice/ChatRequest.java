package com.streamvessel.be.assistant.aiservice;

import java.util.List;

/**
 * One call to the model. {@code system} holds only Stream Vessel's own instructions, never text from
 * storage. The model is never made to call a tool: newer Anthropic models refuse a forced choice.
 */
public record ChatRequest(String system, List<ChatTurn> turns, List<ToolSpec> tools, int maxTokens) {

    public ChatRequest {
        turns = List.copyOf(turns);
        tools = List.copyOf(tools);
    }
}
