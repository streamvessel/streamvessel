package com.streamvessel.be.install;

import com.fasterxml.jackson.annotation.JsonValue;

/** How a user signs in to this install, so the web app shows the matching sign-in page. */
public enum SignInMode {
    /** Stream Vessel's own sign-in page: Google, GitHub and email. The shared install. */
    STREAM_VESSEL_LOGIN("stream-vessel-login"),
    /**
     * A dedicated install in bridge mode: the web app sends the user through the provider console's
     * session pickup, and Stream Vessel signs them in as the console's user.
     */
    CONSOLE_SESSION("console-session"),
    /** A dedicated install with no sign-in path configured: nobody can sign in. */
    NO_SIGN_IN("none");

    private final String wireName;

    SignInMode(String wireName) {
        this.wireName = wireName;
    }

    @JsonValue
    public String wireName() {
        return wireName;
    }
}
