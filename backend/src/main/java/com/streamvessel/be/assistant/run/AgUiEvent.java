package com.streamvessel.be.assistant.run;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.streamvessel.be.assistant.aiservice.dto.AiServiceAnswer;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * The AG-UI events a run sends, as {@code @ag-ui/core} 1.0.5 shapes them. Only these are sent; the
 * shapes are pinned in {@code docs/openapi/assistant.json}.
 */
@JsonInclude(JsonInclude.Include.NON_NULL)
public sealed interface AgUiEvent {

    String type();

    long timestamp();

    record RunStarted(String type, long timestamp, String threadId, String runId) implements AgUiEvent {
        RunStarted(String threadId, String runId) {
            this("RUN_STARTED", now(), threadId, runId);
        }
    }

    record TextMessageStart(String type, long timestamp, String messageId, String role) implements AgUiEvent {
        TextMessageStart(String messageId) {
            this("TEXT_MESSAGE_START", now(), messageId, "assistant");
        }
    }

    record TextMessageContent(String type, long timestamp, String messageId, String delta) implements AgUiEvent {
        TextMessageContent(String messageId, String delta) {
            this("TEXT_MESSAGE_CONTENT", now(), messageId, delta);
        }
    }

    record TextMessageEnd(String type, long timestamp, String messageId) implements AgUiEvent {
        TextMessageEnd(String messageId) {
            this("TEXT_MESSAGE_END", now(), messageId);
        }
    }

    record ToolCallStart(String type, long timestamp, String toolCallId, String toolCallName, String parentMessageId)
            implements AgUiEvent {
        ToolCallStart(String toolCallId, String toolCallName, String parentMessageId) {
            this("TOOL_CALL_START", now(), toolCallId, toolCallName, parentMessageId);
        }
    }

    record ToolCallArgs(String type, long timestamp, String toolCallId, String delta) implements AgUiEvent {
        ToolCallArgs(String toolCallId, String delta) {
            this("TOOL_CALL_ARGS", now(), toolCallId, delta);
        }
    }

    record ToolCallEnd(String type, long timestamp, String toolCallId) implements AgUiEvent {
        ToolCallEnd(String toolCallId) {
            this("TOOL_CALL_END", now(), toolCallId);
        }
    }

    record ToolCallResult(String type, long timestamp, String messageId, String toolCallId, String role, String content)
            implements AgUiEvent {
        ToolCallResult(String messageId, String toolCallId, String content) {
            this("TOOL_CALL_RESULT", now(), messageId, toolCallId, "tool", content);
        }
    }

    record RunFinished(String type, long timestamp, String threadId, String runId, Outcome outcome)
            implements AgUiEvent {
        RunFinished(String threadId, String runId, List<String> pendingToolCallIds) {
            this(
                    "RUN_FINISHED",
                    now(),
                    threadId,
                    runId,
                    new Outcome("success", pendingToolCallIds.isEmpty() ? null : List.copyOf(pendingToolCallIds)));
        }

        @JsonInclude(JsonInclude.Include.NON_NULL)
        public record Outcome(String type, List<String> pendingToolCallIds) {}
    }

    /**
     * What the AI service said, when it answered, travels in {@code metadata.aiService}: AG-UI defines
     * {@code metadata} as open, and a client keeps it where it may drop a field it does not know.
     */
    record RunError(String type, long timestamp, String message, String code, Map<String, Object> metadata)
            implements AgUiEvent {
        RunError(String code, String message, AiServiceAnswer aiService) {
            this(code, message, aiService, List.of());
        }

        /** {@code untakenMessageIds}: queued messages the run never took, for the web app to give back. */
        RunError(String code, String message, AiServiceAnswer aiService, List<String> untakenMessageIds) {
            this("RUN_ERROR", now(), message, code, metadata(aiService, untakenMessageIds));
        }

        /** The same error with {@code more} added to its metadata. */
        RunError with(Map<String, Object> more) {
            Map<String, Object> merged = new LinkedHashMap<>(metadata == null ? Map.of() : metadata);
            merged.putAll(more);
            return new RunError(type, timestamp, message, code, merged.isEmpty() ? null : merged);
        }

        private static Map<String, Object> metadata(AiServiceAnswer aiService, List<String> untakenMessageIds) {
            Map<String, Object> metadata = new LinkedHashMap<>();
            if (aiService != null) {
                metadata.put("aiService", aiService);
            }
            if (!untakenMessageIds.isEmpty()) {
                metadata.put("untakenMessageIds", List.copyOf(untakenMessageIds));
            }
            return metadata.isEmpty() ? null : metadata;
        }
    }

    /** A queued message joined the history at this point. Value: {@code {messageId}}. */
    String QUEUED_MESSAGE_TAKEN = "sv.queued_message_taken";

    /** The user pressed Stop; the {@code RUN_FINISHED} that follows ends a stopped run. Value: {@code {}}. */
    String STOPPED = "sv.stopped";

    /** AG-UI's own event for what it does not define; a client passes it on whole. */
    record Custom(String type, long timestamp, String name, Map<String, Object> value) implements AgUiEvent {
        Custom(String name, Map<String, Object> value) {
            this("CUSTOM", now(), name, Map.copyOf(value));
        }
    }

    private static long now() {
        return System.currentTimeMillis();
    }
}
