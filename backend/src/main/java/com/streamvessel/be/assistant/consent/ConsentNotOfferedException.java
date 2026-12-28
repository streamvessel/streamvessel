package com.streamvessel.be.assistant.consent;

import com.streamvessel.be.assistant.AssistantRefusalException;
import org.springframework.http.HttpStatus;

/** Consent asked for where no waiting card offers it. Answered 409 {@code ConsentNotOffered}. */
public class ConsentNotOfferedException extends AssistantRefusalException {

    public ConsentNotOfferedException() {
        super(
                HttpStatus.CONFLICT,
                "ConsentNotOffered",
                "This change cannot be allowed for the whole bucket. Allow it once instead.");
    }
}
