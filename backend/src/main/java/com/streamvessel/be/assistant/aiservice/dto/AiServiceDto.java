package com.streamvessel.be.assistant.aiservice.dto;

import com.streamvessel.be.assistant.aiservice.AiService;
import com.streamvessel.be.assistant.aiservice.AiServiceKind;
import java.time.Instant;
import java.util.UUID;

/**
 * One of the user's AI services, without its key. {@code keyHint} is the key's last four characters
 * when it is long enough to show them ({@code ApiKeyHint}), and {@code keySavedAt} when it was last
 * saved; both are null for a service saved before they were kept. {@code runBy} is who runs it
 * ({@link AiService#runBy}), shown beside the name wherever the app names the service.
 */
public record AiServiceDto(
        UUID id,
        AiServiceKind kind,
        String name,
        String runBy,
        String baseUrl,
        String model,
        boolean isDefault,
        Instant createdAt,
        String keyHint,
        Instant keySavedAt) {

    public static AiServiceDto of(AiService service) {
        return new AiServiceDto(
                service.getId(),
                service.getKind(),
                service.getName(),
                service.runBy(),
                service.getBaseUrl(),
                service.getModel(),
                service.isDefault(),
                service.getCreatedAt(),
                service.getApiKeyHint(),
                service.getApiKeySavedAt());
    }
}
