package com.streamvessel.be.provider;

import com.streamvessel.be.controller.SwitchedOffEndpointFilter;
import jakarta.servlet.Filter;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.boot.web.servlet.FilterRegistrationBean;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.env.Environment;

/**
 * A provider's dedicated install ({@code provider.dedicated}): checks its settings at start-up.
 * Which features it serves is set per feature in application.properties (FeatureSwitches).
 */
@Configuration
@EnableConfigurationProperties(ProviderProperties.class)
public class DedicatedInstallConfiguration {

    /** Where a bucket from a provider's console is resolved; the Enterprise code serves it. */
    public static final String FEDERATED_BUCKETS = "/api/s3/connections/federated";

    private final ProviderProperties provider;

    public DedicatedInstallConfiguration(
            ProviderProperties provider, ObjectProvider<BridgeSettingsCheck> bridgeSettings, Environment environment) {
        DedicatedInstallCheck.check(provider, bridgeSettings.getIfAvailable(), environment);
        this.provider = provider;
    }

    /** Resolving a bucket from a provider's console is a 404 outside a dedicated install. */
    @Bean
    FilterRegistrationBean<Filter> federatedBucketResolveSwitchedOff() {
        var registration =
                SwitchedOffEndpointFilter.registration("federatedBucketResolveSwitchedOff", FEDERATED_BUCKETS + "/*");
        registration.setEnabled(!provider.dedicated());
        return registration;
    }
}
