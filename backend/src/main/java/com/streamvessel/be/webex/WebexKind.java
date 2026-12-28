package com.streamvessel.be.webex;

import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import com.streamvessel.be.recording.oauth.GrantKind;
import java.util.Arrays;
import java.util.Locale;
import java.util.Optional;

/**
 * What a Webex connection was granted for, and so which scopes its sign-in asks for. Both kinds
 * use the one integration (WebexProperties).
 */
public enum WebexKind implements GrantKind {
    /** The signed-in user's own recordings. */
    PERSONAL("personal"),
    /**
     * Every host's recordings in the signed-in admin's organization: the admin scopes need a full
     * administrator or a compliance officer to sign in. {@link CompanyWebex} adds what it does.
     */
    COMPANY("company");

    private final String wireName;

    WebexKind(String wireName) {
        this.wireName = wireName;
    }

    @JsonValue
    @Override
    public String wireName() {
        return wireName;
    }

    public static Optional<WebexKind> parse(String value) {
        if (value == null) {
            return Optional.empty();
        }
        String wanted = value.trim().toLowerCase(Locale.ROOT);
        return Arrays.stream(values()).filter(k -> k.wireName.equals(wanted)).findFirst();
    }

    @JsonCreator
    public static WebexKind fromWireName(String value) {
        return parse(value).orElseThrow(() -> new IllegalArgumentException("Unknown Webex kind: " + value));
    }
}
