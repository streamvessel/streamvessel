package com.streamvessel.be.assistant.aiservice;

import java.util.UUID;

/**
 * The AI service one run calls: {@code name} as the user named it, {@code runBy} who runs it
 * ({@link AiService#runBy}).
 */
public record RunAiService(UUID id, String name, String runBy, AiServiceEndpoint endpoint) {

    /** The service as cards and settings name it: "Work (Claude) · Anthropic". */
    public String label() {
        return label(name, runBy);
    }

    public static String label(String name, String runBy) {
        if (name == null || name.isBlank() || name.equals(runBy)) {
            return runBy;
        }
        return name + " · " + runBy;
    }
}
