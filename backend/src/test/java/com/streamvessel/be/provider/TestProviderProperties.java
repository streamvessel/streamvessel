package com.streamvessel.be.provider;

import java.util.List;

/** Provider settings the tests start from. */
public final class TestProviderProperties {

    /** The shared Stream Vessel: no provider, nothing switched off. */
    public static final ProviderProperties SHARED_INSTALL =
            new ProviderProperties(false, List.of(), null, noBranding(), bridge(false));

    private TestProviderProperties() {}

    /** A provider's dedicated install whose federated connections use {@code storageEndpoint}. */
    public static ProviderProperties dedicated(String storageEndpoint) {
        return new ProviderProperties(true, List.of(), storageEndpoint, noBranding(), bridge(false));
    }

    public static ProviderProperties.Bridge bridge(boolean enabled) {
        return new ProviderProperties.Bridge(enabled);
    }

    public static ProviderProperties.Branding noBranding() {
        return new ProviderProperties.Branding(null, null, new ProviderProperties.Colors(null, null), null);
    }
}
