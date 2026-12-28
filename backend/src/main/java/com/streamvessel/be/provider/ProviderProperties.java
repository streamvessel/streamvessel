package com.streamvessel.be.provider;

import java.util.List;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.boot.context.properties.bind.DefaultValue;

/**
 * A storage provider's dedicated install: Stream Vessel run by the provider as its bucket console.
 * Every value is off or empty by default, which is the shared Stream Vessel.
 *
 * @param dedicated    whether this install is a provider's console; it then refuses start-up beside
 *                     Google, GitHub or email login ({@link DedicatedInstallCheck})
 * @param storageHosts the provider's S3 and STS host names, which the install's own clients
 *                     (never a user's connection) may reach on a private address; dedicated
 *                     install only
 * @param storageEndpoint the provider's S3 endpoint URL, which every federated connection uses;
 *                     dedicated install only
 * @param branding     what the web app shows in place of Stream Vessel's own name and colours
 * @param bridge       bridge mode: Stream Vessel signs the token it trades for a user's storage
 *                     keys and signs users in from the provider console's session; dedicated
 *                     install with no other login only ({@link DedicatedInstallCheck})
 */
@ConfigurationProperties(prefix = "provider")
public record ProviderProperties(
        boolean dedicated,
        @DefaultValue List<String> storageHosts,
        String storageEndpoint,
        @DefaultValue Branding branding,
        @DefaultValue Bridge bridge) {

    /**
     * @param name       the provider's product name
     * @param logoUrl    an absolute http(s) URL of the provider's logo
     * @param colors     the provider's colours, each a CSS hex colour
     * @param consoleUrl an absolute http(s) URL the web app's "Back to console" link goes to
     */
    public record Branding(
            String name, String logoUrl, @DefaultValue Colors colors, String consoleUrl) {}

    public record Colors(String primary, String accent) {}

    /**
     * @param enabled whether bridge mode is on: {@code provider.bridge.enabled}. Its other settings are
     *                read only by the Enterprise code ({@code BridgeSettings} in {@code ee/})
     */
    public record Bridge(boolean enabled) {}
}
