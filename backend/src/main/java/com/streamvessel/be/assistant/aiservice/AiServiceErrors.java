package com.streamvessel.be.assistant.aiservice;

import java.util.List;
import java.util.Locale;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * Turns an AI service's error answer into an {@link AiServiceException}. A 4xx never becomes a code a
 * retry could help: the web app retries 5xx, and a wrong key would loop.
 */
final class AiServiceErrors {

    private static final int MESSAGE_LENGTH = 500;

    /**
     * How services say the model itself cannot use tools. Only these mean "choose another model": a
     * complaint about one of our tool schemas or parameters is our request's fault, so it stays
     * {@code AiServiceRefused} with the service's own words.
     */
    private static final List<String> MODEL_HAS_NO_TOOLS = List.of(
            "does not support tools",
            "does not support tool calling",
            "does not support tool calls",
            "does not support function calling",
            "tools are not supported",
            "tools not supported",
            "does not support tool_use",
            "unsupported parameter: tools",
            "tool use is not supported",
            "tool calling is not supported",
            "function calling is not supported",
            "function calling is not enabled",
            "'tools' is not supported",
            "support tool use");

    private AiServiceErrors() {}

    static AiServiceException of(int status, String body, JsonMapper json) {
        String message = messageOf(body, json);
        String lower = message.toLowerCase(Locale.ROOT);
        AiServiceErrorCode code;
        if (status == 401 || status == 403) {
            code = AiServiceErrorCode.AiServiceRejectedKey;
        } else if (status == 429) {
            code = AiServiceErrorCode.AiServiceRateLimited;
        } else if (status >= 500) {
            code = AiServiceErrorCode.AiServiceUnavailable;
        } else if (lower.contains("context_length_exceeded")
                || lower.contains("prompt is too long")
                || lower.contains("maximum context length")
                || lower.contains("context window")) {
            code = AiServiceErrorCode.ContextTooLong;
        } else if (MODEL_HAS_NO_TOOLS.stream().anyMatch(lower::contains)) {
            code = AiServiceErrorCode.ToolsUnsupported;
        } else {
            code = AiServiceErrorCode.AiServiceRefused;
        }
        return new AiServiceException(code, status, message);
    }

    /** The AI service's own words: {@code error.message} in both formats, else the body's start. */
    static String messageOf(String body, JsonMapper json) {
        String message = body == null ? "" : body;
        try {
            JsonNode error = json.readTree(message).path("error");
            String text =
                    error.isString() ? error.asString() : error.path("message").asString("");
            String code = error.path("code").asString("");
            if (!text.isBlank()) {
                message = code.isBlank() || text.contains(code) ? text : text + " (" + code + ")";
            }
        } catch (RuntimeException notJson) {
            // Keep the body as it came.
        }
        message = message.strip();
        return message.length() <= MESSAGE_LENGTH ? message : message.substring(0, MESSAGE_LENGTH);
    }
}
