package com.streamvessel.be.install;

import com.streamvessel.be.provider.ProviderProperties;

/**
 * What an app needs to know about this server before anyone signs in.
 *
 * @param dedicated whether this is a storage provider's dedicated install
 * @param branding  the provider's name, logo, colours and "Back to console" link; null in the
 *                  shared install
 * @param signIn    how a user signs in
 * @param features  which optional features this server serves
 */
public record InstallConfig(
        boolean dedicated, ProviderProperties.Branding branding, SignIn signIn, InstallFeatures features) {}
