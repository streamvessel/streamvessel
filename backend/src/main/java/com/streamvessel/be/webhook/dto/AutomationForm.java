package com.streamvessel.be.webhook.dto;

import com.fasterxml.jackson.annotation.JsonIgnore;
import jakarta.validation.constraints.AssertTrue;
import java.util.UUID;

/** The fields create and update share: what to watch and where to send it. */
public interface AutomationForm {

    String name();

    UUID connectionId();

    String bucket();

    String prefix();

    Boolean recursive();

    String glob();

    CheckInterval interval();

    String targetUrl();

    Integer linkMinutes();

    Boolean signatureEnabled();

    @JsonIgnore
    @AssertTrue(message = "0, or 5 to 60")
    default boolean isLinkMinutesValid() {
        return Limits.linkMinutesAllowed(linkMinutes());
    }

    /** A blank pattern means every file, the same as none. */
    static String normalizeGlob(String glob) {
        return glob == null || glob.isBlank() ? null : glob;
    }
}
