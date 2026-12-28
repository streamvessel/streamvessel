package com.streamvessel.be.repository.entity;

import com.fasterxml.jackson.annotation.JsonValue;
import java.util.Arrays;

/**
 * Where an S3 connection's keys come from. The stored and wire form is lowercase, as for
 * {@link Connector}.
 */
public enum CredentialMode {
    /** The user typed a key pair, which is stored encrypted (an assume-role connection too). */
    STORED_KEY("stored-key"),
    /**
     * Stores no keys: short-lived ones are traded for the user at the storage provider. Created by
     * the provider sign-in and locked: the user cannot edit or delete it.
     */
    FEDERATED("federated");

    private final String wireName;

    CredentialMode(String wireName) {
        this.wireName = wireName;
    }

    @JsonValue
    public String wireName() {
        return wireName;
    }

    public static CredentialMode fromWireName(String wireName) {
        if (wireName == null) {
            return STORED_KEY;
        }
        return Arrays.stream(values())
                .filter(mode -> mode.wireName.equals(wireName))
                .findFirst()
                .orElseThrow(() -> new IllegalArgumentException("Unknown credential mode: " + wireName));
    }
}
