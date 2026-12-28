package com.streamvessel.be.webhook.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;

/**
 * What the n8n node sent about its workflow. The UI shows an "Open in n8n" link when
 * {@code editorUrl} is set.
 */
public record ManagedRefDto(
        @NotBlank @Size(max = 200) String workflowId,
        @Size(max = 200) String workflowName,

        @Size(max = Limits.URL_MAX) @Pattern(regexp = Limits.HTTPS_URL)
        String editorUrl) {}
