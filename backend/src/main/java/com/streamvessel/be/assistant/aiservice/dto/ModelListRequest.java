package com.streamvessel.be.assistant.aiservice.dto;

import com.streamvessel.be.assistant.aiservice.AiServiceKind;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import java.util.UUID;

/**
 * Which models an AI service offers, asked from the form before or after it is saved. The key is
 * {@code apiKey} when the user typed one, else the stored key of {@code serviceId}, which is used only
 * while {@code kind} and {@code baseUrl} still match it.
 */
public record ModelListRequest(
        @NotNull AiServiceKind kind,
        @Size(max = 2048) String baseUrl,
        @Size(max = 1000) String apiKey,
        UUID serviceId) {

    /** Never prints the key. */
    @Override
    public String toString() {
        return "ModelListRequest[kind=" + kind + ", baseUrl=" + baseUrl + ", serviceId=" + serviceId + "]";
    }
}
