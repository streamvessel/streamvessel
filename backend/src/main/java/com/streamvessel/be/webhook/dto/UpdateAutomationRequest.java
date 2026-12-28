package com.streamvessel.be.webhook.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.util.UUID;

/**
 * {@code PUT /api/webhooks/{id}}: the whole form, custom automations only. Changing the connection,
 * bucket, prefix, {@code recursive} or {@code glob} restarts the watch (the next check sends
 * nothing); changing only the name, URL, interval or link keeps its place. A URL on a new host
 * needs approval, as on create. The secret and header have their own endpoints. Turning the
 * signature off needs a stored header, which only the service can check
 * ({@code ReceiverAuthRequired}).
 */
public record UpdateAutomationRequest(
        @NotBlank @Size(max = Limits.NAME_MAX) String name,
        @NotNull UUID connectionId,
        @NotBlank @Size(max = Limits.BUCKET_MAX) String bucket,
        @NotNull @Size(max = Limits.PREFIX_MAX) String prefix,
        @NotNull Boolean recursive,
        @Size(max = Limits.GLOB_MAX) String glob,
        @NotNull CheckInterval interval,

        @NotBlank @Size(max = Limits.URL_MAX) @Pattern(regexp = Limits.HTTPS_URL)
        String targetUrl,

        @NotNull Integer linkMinutes,
        @NotNull Boolean signatureEnabled)
        implements AutomationForm {

    public UpdateAutomationRequest {
        glob = AutomationForm.normalizeGlob(glob);
    }
}
