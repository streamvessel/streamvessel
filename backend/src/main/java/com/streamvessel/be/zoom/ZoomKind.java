package com.streamvessel.be.zoom;

import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.streamvessel.be.recording.oauth.GrantKind;
import java.util.Arrays;
import java.util.Locale;
import java.util.Optional;

/**
 * Which Zoom Marketplace app a connection was granted through. Zoom fixes user- or admin-managed
 * when an app is created, so each kind is its own app with its own client id and secret.
 */
public enum ZoomKind implements GrantKind {
    /** User-managed: the signed-in user's own recordings. */
    PERSONAL("personal"),
    /** Admin-managed: every user's recordings in the Zoom account. {@link CompanyZoom} adds what it does. */
    COMPANY("company");

    private final String wireName;

    ZoomKind(String wireName) {
        this.wireName = wireName;
    }

    @JsonValue
    @Override
    public String wireName() {
        return wireName;
    }

    public static Optional<ZoomKind> parse(String value) {
        if (value == null) {
            return Optional.empty();
        }
        String wanted = value.trim().toLowerCase(Locale.ROOT);
        return Arrays.stream(values()).filter(k -> k.wireName.equals(wanted)).findFirst();
    }

    @JsonCreator
    public static ZoomKind fromWireName(String value) {
        return parse(value).orElseThrow(() -> new IllegalArgumentException("Unknown Zoom kind: " + value));
    }
}
