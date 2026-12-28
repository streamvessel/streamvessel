package com.streamvessel.be.webhook.dto;

import com.fasterxml.jackson.annotation.JsonIgnore;
import jakarta.validation.Valid;
import jakarta.validation.constraints.AssertTrue;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.util.UUID;

/**
 * {@code POST /api/webhooks}, and the body of a draft test ({@code POST /api/webhooks/test}).
 * Absent optional fields take the form's defaults: subfolders on, every 5 minutes, a 60-minute
 * download link, signature on with a generated secret.
 *
 * @param prefix      the watched folder; empty watches the whole bucket. {@code inbox} and
 *                    {@code inbox/} are the same folder
 * @param glob        only files whose name matches are sent ({@code *.pdf}); null or blank sends all
 * @param linkMinutes download link lifetime in each delivery, 5 to 60; 0 sends no link
 * @param secret      the user's own signing secret, {@code whsec_} and the base64 of 24 to 64
 *                    bytes; null generates one
 * @param header      an extra header sent with every delivery; null sends none
 * @param managedBy   set only by the n8n node, with {@code managedRef}; only a token may set it
 */
public record CreateAutomationRequest(
        @NotBlank @Size(max = Limits.NAME_MAX) String name,
        @NotNull UUID connectionId,
        @NotBlank @Size(max = Limits.BUCKET_MAX) String bucket,
        @NotNull @Size(max = Limits.PREFIX_MAX) String prefix,
        Boolean recursive,
        @Size(max = Limits.GLOB_MAX) String glob,
        CheckInterval interval,

        @NotBlank @Size(max = Limits.URL_MAX) @Pattern(regexp = Limits.HTTPS_URL)
        String targetUrl,

        Integer linkMinutes,
        Boolean signatureEnabled,

        @Size(min = Limits.SECRET_MIN, max = Limits.SECRET_MAX) @Pattern(regexp = Limits.SECRET_FORMAT)
        String secret,

        @Valid HeaderRequest header,
        ManagedBy managedBy,
        @Valid ManagedRefDto managedRef)
        implements AutomationForm {

    public CreateAutomationRequest {
        glob = AutomationForm.normalizeGlob(glob);
        recursive = recursive == null || recursive;
        interval = interval == null ? CheckInterval.DEFAULT : interval;
        linkMinutes = linkMinutes == null ? Limits.LINK_MINUTES_DEFAULT : linkMinutes;
        signatureEnabled = signatureEnabled == null || signatureEnabled;
    }

    /** Without a signature or a header, a target cannot tell our requests from anyone else's. */
    @JsonIgnore
    @AssertTrue(message = "signature or header required")
    public boolean isReceiverAuthenticated() {
        return signatureEnabled || header != null;
    }

    @JsonIgnore
    @AssertTrue(message = "a secret needs the signature on")
    public boolean isSecretWithSignature() {
        return secret == null || signatureEnabled;
    }

    @JsonIgnore
    @AssertTrue(message = "managedBy and managedRef go together")
    public boolean isManagedComplete() {
        return (managedBy == null) == (managedRef == null);
    }
}
