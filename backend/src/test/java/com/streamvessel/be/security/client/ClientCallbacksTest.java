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
}
