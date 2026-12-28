package com.streamvessel.be.ee.install;

import com.streamvessel.be.ee.ConditionalOnEnterprise;
import com.streamvessel.be.ee.provider.BridgeSettings;
import com.streamvessel.be.install.ProviderFront;
import com.streamvessel.be.install.SignIn;
import com.streamvessel.be.install.SignInMode;
import com.streamvessel.be.provider.ProviderProperties;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

/** The provider's branding from its settings, and sign-in through its console where bridge mode is on. */
@Component
@ConditionalOnEnterprise
@RequiredArgsConstructor
public class DedicatedProviderFront implements ProviderFront {

    private final ProviderProperties provider;
    private final BridgeSettings bridgeSettings;

    @Override
    public ProviderProperties.Branding branding() {
        return provider.branding();
    }

    @Override
    public SignIn signIn() {
        // A dedicated install refuses to start beside Google, GitHub or email (DedicatedInstallCheck).
        boolean bridge = provider.bridge().enabled();
        return new SignIn(
                bridge ? SignInMode.CONSOLE_SESSION : SignInMode.NO_SIGN_IN,
                false,
                false,
                false,
                bridge ? bridgeSettings.signIn().watcherPage().trim() : null);
    }
}
