package com.streamvessel.be.provider;

import com.streamvessel.be.enterprise.EnterpriseSwitch;
import com.streamvessel.be.security.otp.EmailLoginConfiguration;
import java.net.URI;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.TreeSet;
import java.util.regex.Pattern;
import java.util.stream.Stream;
import org.jspecify.annotations.Nullable;
import org.springframework.boot.context.properties.bind.Bindable;
import org.springframework.boot.context.properties.bind.Binder;
import org.springframework.boot.security.oauth2.client.autoconfigure.OAuth2ClientProperties;
import org.springframework.core.env.Environment;
import org.springframework.util.StringUtils;

/**
 * Refuses start-up on a provider setting that is unsafe or would not do what it says. Bridge mode
 * runs only in a dedicated install, and a dedicated install signs users in only through the
 * provider: any other login would create accounts the provider never vouched for. Only a dedicated
 * install may name storage hosts allowed on private addresses, or the storage endpoint federated
 * connections use. All of it is an Enterprise feature, so any of these settings also needs
 * {@link EnterpriseSwitch}.
 */
public final class DedicatedInstallCheck {

    static final String OAUTH_REGISTRATIONS = "spring.security.oauth2.client.registration";

    private static final String BRIDGE_ENABLED = "provider.bridge.enabled";

    /** A bare host name or IPv4 literal: no scheme, port, path, wildcard or bracketed IPv6. */
    private static final Pattern HOST = Pattern.compile("[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?\\.?");

    private static final Pattern CSS_HEX_COLOR = Pattern.compile("#([0-9A-Fa-f]{3}|[0-9A-Fa-f]{6})");

    private DedicatedInstallCheck() {}

    /**
     * @param bridgeSettings checks bridge mode's own settings; null in a build without the Enterprise code
     * @throws IllegalStateException naming every problem found, so one restart fixes them all
     */
    public static void check(
            ProviderProperties provider, @Nullable BridgeSettingsCheck bridgeSettings, Environment environment) {
        List<String> problems = new ArrayList<>();
        if (setsAnything(provider)) {
            requireEnterprise(bridgeSettings, environment, problems);
        }
        // Checked apart from dedicated: storage trusting the signer accepts any token it signs, so
        // it must never run in the shared Stream Vessel.
        if (provider.bridge().enabled()) {
            requireNoOtherLogin("bridge mode", environment, problems);
            // Binding also reads on, yes and 1, but the bridge beans' condition only true: such an install
            // would start with a sign-in page nobody can sign in on.
            if (!"true".equalsIgnoreCase(environment.getProperty(BRIDGE_ENABLED))) {
                problems.add(BRIDGE_ENABLED + " (PROVIDER_BRIDGE_ENABLED) turns bridge mode on only as true; got '"
                        + environment.getProperty(BRIDGE_ENABLED) + "'");
            }
            if (!provider.dedicated()) {
                problems.add("bridge mode (provider.bridge.enabled) runs only in a provider's dedicated install;"
                        + " set provider.dedicated=true or turn bridge mode off");
            }
            if (bridgeSettings != null) {
                bridgeSettings.check(provider, problems);
            }
        } else if (provider.dedicated()) {
            requireNoOtherLogin("a dedicated install", environment, problems);
        }
        // It lifts the address rule for every host, which provider.storage-hosts exists to avoid.
        if (provider.dedicated()
                && environment.getProperty("app.storage.allow-private-endpoints", Boolean.class, false)) {
            problems.add("a dedicated install cannot set app.storage.allow-private-endpoints; list the provider's"
                    + " S3 and STS hosts in provider.storage-hosts instead");
        }
        if (!provider.dedicated() && provider.storageHosts().stream().anyMatch(host -> !host.isBlank())) {
            problems.add("provider.storage-hosts is allowed on private addresses, so only a dedicated install"
                    + " (provider.dedicated=true) may set it");
        }
        for (String host : provider.storageHosts()) {
            // A blank entry, from a trailing or doubled comma, names nothing; the resolver skips it too.
            if (!host.isBlank() && !HOST.matcher(host.trim()).matches()) {
                problems.add("provider.storage-hosts must list bare host names, without a scheme, port, path or"
                        + " wildcard; got '" + host + "'");
            }
        }
        if (provider.storageEndpoint() != null && !provider.storageEndpoint().isBlank()) {
            if (!provider.dedicated()) {
                problems.add("provider.storage-endpoint is for federated connections, so only a dedicated install"
                        + " (provider.dedicated=true) may set it");
            }
            requireWebUrl("provider.storage-endpoint", provider.storageEndpoint(), problems);
        }
        var branding = provider.branding();
        requireWebUrl("provider.branding.logo-url", branding.logoUrl(), problems);
        requireWebUrl("provider.branding.console-url", branding.consoleUrl(), problems);
        requireColor("provider.branding.colors.primary", branding.colors().primary(), problems);
        requireColor("provider.branding.colors.accent", branding.colors().accent(), problems);
        if (!problems.isEmpty()) {
            throw new IllegalStateException("Refusing to start: " + String.join("; ", problems));
        }
    }

    /** {@code value} as an absolute http or https URL with a host, or empty. */
    public static Optional<URI> webUrl(String value) {
        try {
            URI uri = URI.create(value.trim());
            String scheme = uri.getScheme();
            boolean web = "https".equalsIgnoreCase(scheme) || "http".equalsIgnoreCase(scheme);
            return web && uri.getHost() != null ? Optional.of(uri) : Optional.empty();
        } catch (IllegalArgumentException unparsable) {
            return Optional.empty();
        }
    }

    /** Whether any setting asks for a provider's install. Blank ones are what application.properties ships. */
    private static boolean setsAnything(ProviderProperties provider) {
        var branding = provider.branding();
        return provider.dedicated()
                || provider.bridge().enabled()
                || provider.storageHosts().stream().anyMatch(StringUtils::hasText)
                || Stream.of(
                                provider.storageEndpoint(),
                                branding.name(),
                                branding.logoUrl(),
                                branding.consoleUrl(),
                                branding.colors().primary(),
                                branding.colors().accent())
                        .anyMatch(StringUtils::hasText);
    }

    /** Without this a build that lacks {@code ee/} would start half a provider's install: no sign-in, no checks. */
    private static void requireEnterprise(
            @Nullable BridgeSettingsCheck bridgeSettings, Environment environment, List<String> problems) {
        if (!EnterpriseSwitch.isOn(environment)) {
            problems.add("the provider.* settings are an Enterprise feature; set " + EnterpriseSwitch.PROPERTY
                    + "=true (APP_ENTERPRISE_ENABLED) to turn it on under the terms of LICENSE_ENTERPRISE, or remove"
                    + " them");
        } else if (bridgeSettings == null) {
            problems.add("the provider.* settings need the Enterprise code (the ee/ folder), which this build lacks");
        }
    }

    private static void requireNoOtherLogin(String what, Environment environment, List<String> problems) {
        var socialLogins = socialLoginsOf(environment);
        if (!socialLogins.isEmpty()) {
            problems.add(what + " cannot run beside sign-in with " + String.join(", ", socialLogins) + "; remove the "
                    + OAUTH_REGISTRATIONS + ".* settings");
        }
        if (environment.getProperty(EmailLoginConfiguration.ENABLED_PROPERTY, Boolean.class, true)) {
            problems.add(what + " cannot run beside sign-in by email; set " + EmailLoginConfiguration.ENABLED_PROPERTY
                    + "=false (APP_EMAIL_LOGIN_ENABLED)");
        }
    }

    /** Every OAuth2 login registration configured, whatever its provider, bound as Boot binds them. */
    private static TreeSet<String> socialLoginsOf(Environment environment) {
        return new TreeSet<>(Binder.get(environment)
                .bind(OAUTH_REGISTRATIONS, Bindable.mapOf(String.class, OAuth2ClientProperties.Registration.class))
                .orElse(Map.of())
                .keySet());
    }

    private static void requireWebUrl(String property, String value, List<String> problems) {
        if (!StringUtils.hasText(value) || webUrl(value).isPresent()) {
            return;
        }
        problems.add(property + " must be an absolute http or https URL; got '" + value + "'");
    }

    private static void requireColor(String property, String value, List<String> problems) {
        if (value != null
                && !value.isBlank()
                && !CSS_HEX_COLOR.matcher(value.trim()).matches()) {
            problems.add(property + " must be a hex colour such as #1a73e8; got '" + value + "'");
        }
    }
}
