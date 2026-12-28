package com.streamvessel.be.install;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.security.SignInMethods;
import org.junit.jupiter.api.Test;

/** Which buttons the shared install asks an app for. */
class SignInTest {

    @Test
    void theSharedInstallOffersWhatIsConfigured() {
        assertThat(SignIn.streamVessel(new SignInMethods(true, false, true)))
                .isEqualTo(new SignIn(SignInMode.STREAM_VESSEL_LOGIN, true, false, true, null));
    }
}
