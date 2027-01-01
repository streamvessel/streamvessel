package com.streamvessel.be.security.client;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

class ClientCallbacksTest {

    private static final String ID = "abcdefghijklmnopabcdefghijklmnop";
    private static final String CALLBACK = "https://" + ID + ".chromiumapp.org/";

    private final ClientCallbacks callbacks = new ClientCallbacks(ID);

    @Test
    void aConfiguredIdResolvesToItsCallbackUrl() {
        assertThat(callbacks.resolve(CALLBACK)).contains(CALLBACK);
    }

    @Test
    void severalIdsAreAllAllowed() {
        ClientCallbacks several = new ClientCallbacks(" first , second ");

        assertThat(several.resolve("https://first.chromiumapp.org/")).isPresent();
        assertThat(several.resolve("https://second.chromiumapp.org/")).isPresent();
        assertThat(several.resolve("https://third.chromiumapp.org/")).isEmpty();
    }

    /**
     * Every one of these is accepted by some plausible non-exact match — a prefix test takes the
     * first, a suffix test the second, a "contains our host" test the third, and path normalisation
     * the fourth.
     */
    @ParameterizedTest
    @ValueSource(
            strings = {
                "https://" + ID + ".chromiumapp.org.evil.com/",
                "https://evil.example/?x=https://" + ID + ".chromiumapp.org/",
                "https://evil.example/https://" + ID + ".chromiumapp.org/",
                "https://" + ID + ".chromiumapp.org/../",
                "https://" + ID + ".chromiumapp.org",
                "http://" + ID + ".chromiumapp.org/",
                "https://ABCDEFGHIJKLMNOPABCDEFGHIJKLMNOP.chromiumapp.org/",
            })
    void anythingOtherThanTheExactUrlIsRefused(String candidate) {
        assertThat(callbacks.resolve(candidate)).isEmpty();
    }

    @Test
    void nullIsRefusedRatherThanThrowing() {
        assertThat(callbacks.resolve(null)).isEmpty();
    }

    /**
     * Production ships this property blank, so the unconfigured case must allow nothing rather than
     * allowing {@code https://.chromiumapp.org/}.
     */
    @Test
    void anUnconfiguredAllowlistAllowsNothing() {
        ClientCallbacks unconfigured = new ClientCallbacks("");

        assertThat(unconfigured.resolve("https://.chromiumapp.org/")).isEmpty();
        assertThat(unconfigured.resolve(CALLBACK)).isEmpty();
    }

    /** The desktop app listens on whichever port is free, with no setting on the server. */
    @ParameterizedTest
    @ValueSource(strings = {"1024", "49152", "65535"})
    void theDesktopAppsListenerIsAllowedOnAnyUnprivilegedPort(String port) {
        String callback = "http://127.0.0.1:" + port + "/callback";

        assertThat(new ClientCallbacks("").resolve(callback)).contains(callback);
    }

    @ParameterizedTest
    @ValueSource(
            strings = {
                "http://localhost:49152/callback",
                "http://127.0.0.2:49152/callback",
                "http://[::1]:49152/callback",
                "https://127.0.0.1:49152/callback",
                "http://127.0.0.1/callback",
                "http://127.0.0.1:80/callback",
                "http://127.0.0.1:1023/callback",
                "http://127.0.0.1:65536/callback",
                "http://127.0.0.1:049152/callback",
                "http://127.0.0.1:49152/",
                "http://127.0.0.1:49152/callback/",
                "http://127.0.0.1:49152/callback?next=https://evil.example",
                "http://127.0.0.1:49152/callback#",
                "http://127.0.0.1:49152/callback\n",
                "http://127.0.0.1:49152@evil.example/callback",
                "http://127.0.0.1.evil.example:49152/callback",
                "http://user@127.0.0.1:49152/callback",
            })
    void nothingElseOnOrOffTheComputerPassesForTheDesktopAppsListener(String candidate) {
        assertThat(callbacks.resolve(candidate)).isEmpty();
    }
}
