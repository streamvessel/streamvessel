package com.streamvessel.be.repository.entity;

import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import java.util.Arrays;
import java.util.Locale;

/**
 * Which kind of storage a connection describes. The stored and wire form is lowercase, never the
 * constant name, so the column, the JSON and this type all say the same word.
 */
public enum Connector {
    S3("s3", false),
    GITHUB("github", false),
    DRIVE("drive", false),
    /** Zoom cloud recordings; the backend holds its tokens (oauth_connection_tokens, V034). */
    ZOOM("zoom", true),
    /** Webex meeting recordings; the backend holds its tokens, like Zoom's (V039). */
    WEBEX("webex", true),
    /** Azure Blob Storage: the account name is the access key, a SAS token or account key the secret. */
    AZURE("azure", false);

    private final String wireName;
    private final boolean createdBySignIn;

    Connector(String wireName, boolean createdBySignIn) {
        this.wireName = wireName;
        this.createdBySignIn = createdBySignIn;
    }

    /** Its tokens come from a provider sign-in, so the generic create body must refuse it. */
    public boolean createdBySignIn() {
        return createdBySignIn;
    }

    @JsonValue
    public String wireName() {
        return wireName;
    }

    /** An absent connector is an S3 one — the reading every client written before this field gets. */
    public static Connector orDefault(Connector connector) {
        return connector == null ? S3 : connector;
    }

    @JsonCreator
    public static Connector fromWireName(String wireName) {
        if (wireName == null) {
            return S3;
        }
        String wanted = wireName.trim().toLowerCase(Locale.ROOT);
        return Arrays.stream(values())
                .filter(connector -> connector.wireName.equals(wanted))
                .findFirst()
                .orElseThrow(() -> new IllegalArgumentException("Unknown connector: " + wireName));
    }
}
