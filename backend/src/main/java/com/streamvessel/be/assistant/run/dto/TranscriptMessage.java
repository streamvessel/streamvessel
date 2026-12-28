package com.streamvessel.be.assistant.run.dto;

import com.fasterxml.jackson.annotation.JsonInclude;
import java.util.List;

/** One AG-UI message: a user's, the assistant's with its tool calls, or a tool's result. */
@JsonInclude(JsonInclude.Include.NON_NULL)
public record TranscriptMessage(
        String id, String role, String content, List<TranscriptToolCall> toolCalls, String toolCallId) {}
