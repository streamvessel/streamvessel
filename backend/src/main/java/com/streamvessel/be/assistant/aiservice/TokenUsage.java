package com.streamvessel.be.assistant.aiservice;

import tools.jackson.databind.JsonNode;

/**
 * Tokens one call used, as the AI service reported them; {@code null} when it did not say. Output
 * includes thinking, which the model is billed for even when its text is not returned.
 */
public record TokenUsage(Long inputTokens, Long outputTokens) {

    public static final TokenUsage UNREPORTED = new TokenUsage(null, null);

    /** Reads {@code usage} from an answer, under the field names its wire format uses. */
    static TokenUsage of(JsonNode usage, String inputField, String outputField) {
        return new TokenUsage(count(usage.path(inputField)), count(usage.path(outputField)));
    }

    private static Long count(JsonNode field) {
        return field.isIntegralNumber() ? field.asLong() : null;
    }
}
