package com.streamvessel.be.ee.install;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.ee.provider.TestBridgeSettings;
import com.streamvessel.be.install.SignIn;
import com.streamvessel.be.install.SignInMode;
import com.streamvessel.be.provider.ProviderProperties;
import com.streamvessel.be.provider.TestProviderProperties;
import java.util.List;
import org.junit.jupiter.api.Test;

/** What a dedicated install tells an app before sign-in. */
class DedicatedProviderFrontTest {

    private static ProviderProperties dedicated(boolean bridgeMode) {
        return new ProviderProperties(
                true, List.of(), null, TestProviderProperties.noBranding(), TestProviderProperties.bridge(bridgeMode));
    }

    @Test
    void inBridgeModeUsersSignInThroughTheConsoleSession() {
        assertThat(new DedicatedProviderFront(dedicated(true), TestBridgeSettings.bridge()).signIn())
                .isEqualTo(new SignIn(
                        SignInMode.CONSOLE_SESSION,
                        false,
                        false,
                        false,
                        "https://console.provider.test/stream-vessel/watcher.html"));
    }

    @Test
    void withNoSignInPathItSaysSo() {
        assertThat(new DedicatedProviderFront(dedicated(false), TestBridgeSettings.bridge()).signIn())
                .isEqualTo(new SignIn(SignInMode.NO_SIGN_IN, false, false, false, null));
    }
}
