package com.streamvessel.be.assistant.aiservice.dto;

import com.streamvessel.be.assistant.aiservice.AiServiceKind;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;

/**
 * Create or change an AI service. {@code apiKey} is required on create; on update, null keeps the
 * stored key. {@code baseUrl} is for {@link AiServiceKind#OPENAI_COMPATIBLE} only.
 */
public record AiServiceRequest(
        @NotNull AiServiceKind kind,
        @NotBlank @Size(max = 100) String name,
        @Size(max = 2048) String baseUrl,
        @NotBlank @Size(max = 200) String model,
        @Size(max = 1000) String apiKey,
        Boolean isDefault) {

    /** Never prints the key. */
    @Override
    public String toString() {
        return "AiServiceRequest[kind=" + kind + ", name=" + name + ", baseUrl=" + baseUrl + ", model=" + model + "]";
    }
}
