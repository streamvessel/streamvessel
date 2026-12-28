package com.streamvessel.be.install;

import com.streamvessel.be.provider.ProviderProperties;

/**
 * How a storage provider's dedicated install presents itself to an app before sign-in: an Enterprise
 * feature, so {@code ee/} holds the one implementation. A dedicated install without it refuses to
 * start ({@code DedicatedInstallCheck}).
 */
public interface ProviderFront {

    /** The provider's name, logo, colours and "Back to console" link. */
    ProviderProperties.Branding branding();

    /** The provider's sign-in; never Stream Vessel's own. */
    SignIn signIn();
}
