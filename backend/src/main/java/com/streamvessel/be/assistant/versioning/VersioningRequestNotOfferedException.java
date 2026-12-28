package com.streamvessel.be.assistant.versioning;

import com.streamvessel.be.assistant.AssistantRefusalException;
import org.springframework.http.HttpStatus;

/** Asking the owner is not offered for this share. Answered 409 {@code VersioningRequestNotOffered}. */
public class VersioningRequestNotOfferedException extends AssistantRefusalException {

    public VersioningRequestNotOfferedException() {
        super(
                HttpStatus.CONFLICT,
                "VersioningRequestNotOffered",
                "The owner of this connection cannot be asked from here.");
    }
}
