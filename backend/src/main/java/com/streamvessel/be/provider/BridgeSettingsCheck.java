package com.streamvessel.be.provider;

import java.util.List;

/**
 * Checks the settings only bridge mode reads. The Enterprise code implements it, so its bean also
 * tells {@link DedicatedInstallCheck} that this build has that code.
 */
public interface BridgeSettingsCheck {

    /** Adds to {@code problems} every bridge-mode setting that is missing or unsafe. */
    void check(ProviderProperties provider, List<String> problems);
}
