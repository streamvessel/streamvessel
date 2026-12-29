package com.streamvessel.be.feature;

import com.streamvessel.be.controller.S3Controller;
import com.streamvessel.be.controller.SwitchedOffEndpointFilter;
import com.streamvessel.be.mcp.McpEndpoints;
import com.streamvessel.be.mcp.oauth.McpAuthorizationServerConfig;
import com.streamvessel.be.publiclink.PublicLinkViewController;
import com.streamvessel.be.webex.WebexController;
import com.streamvessel.be.zoom.ZoomController;
import jakarta.servlet.Filter;
import java.util.Set;
import org.springframework.boot.web.servlet.FilterRegistrationBean;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.env.Environment;

/**
 * Reads each feature's switch once and, for a feature that is off, answers 404 on its paths ahead
 * of Spring Security, signed in or not. Log ingest and automations also leave their controllers
 * out when off. Every switch is read through {@link FeatureSwitch}.
 */
@Configuration
public class FeatureSwitchConfiguration {

    @Bean
    FeatureSwitches featureSwitches(Environment environment) {
        return new FeatureSwitches(
                FeatureSwitch.SHARING.isOn(environment),
                FeatureSwitch.PUBLIC_LINKS.isOn(environment),
                FeatureSwitch.MCP.isOn(environment),
                FeatureSwitch.LOG_INGEST.isOn(environment),
                FeatureSwitch.AUTOMATIONS.isOn(environment),
                FeatureSwitch.ZOOM.isOn(environment),
                FeatureSwitch.WEBEX.isOn(environment),
                FeatureSwitch.MAINTENANCE.isOn(environment),
                FeatureSwitch.ASSISTANT.isOn(environment));
    }

    @Bean
    FilterRegistrationBean<Filter> sharingSwitchedOff(FeatureSwitches features) {
        // Adding a public link makes a share, which would grant nothing while sharing is off.
        return switchedOffUnless(
                features.sharing(), "sharingSwitchedOff", "/api/s3/shares/*", "/api/public-links/added");
    }

    @Bean
    FilterRegistrationBean<Filter> publicLinksSwitchedOff(FeatureSwitches features) {
        // The owner's API and the anonymous visitor's.
        return switchedOffUnless(
                features.publicLinks(),
                "publicLinksSwitchedOff",
                "/api/public-links/*",
                PublicLinkViewController.PATH + "/*");
    }

    @Bean
    FilterRegistrationBean<Filter> mcpSwitchedOff(FeatureSwitches features) {
        // The authorization server's defaults outside /oauth are named one by one, because
        // /oauth2/authorization is Google and GitHub sign-in.
        return switchedOffUnless(
                features.mcp(),
                "mcpSwitchedOff",
                McpEndpoints.MCP_PATH + "/*",
                "/api/mcp/*",
                "/oauth/*",
                McpAuthorizationServerConfig.METADATA + "/*",
                McpEndpoints.PROTECTED_RESOURCE_METADATA_PREFIX + "/*",
                "/oauth2/par",
                "/oauth2/device_authorization",
                "/oauth2/device_verification");
    }

    @Bean
    FilterRegistrationBean<Filter> logIngestSwitchedOff(FeatureSwitches features) {
        return switchedOffUnless(features.logIngest(), "logIngestSwitchedOff", "/api/ingest/*", "/ingest/*");
    }

    @Bean
    FilterRegistrationBean<Filter> automationsSwitchedOff(FeatureSwitches features) {
        return switchedOffUnless(features.automations(), "automationsSwitchedOff", "/api/webhooks/*");
    }

    @Bean
    FilterRegistrationBean<Filter> assistantSwitchedOff(FeatureSwitches features) {
        return switchedOffUnless(features.assistant(), "assistantSwitchedOff", "/api/assistant/*");
    }

    @Bean
    FilterRegistrationBean<Filter> zoomSwitchedOff(FeatureSwitches features) {
        // Availability still answers, with no kind, so an older app says "not set up". The webhook
        // stays on: it reports a removed app, and Zoom disables a webhook that keeps failing.
        return switchedOffUnless(
                features.zoom(), "zoomSwitchedOff", Set.of(ZoomController.AVAILABILITY_PATH), "/api/zoom/*");
    }

    @Bean
    FilterRegistrationBean<Filter> webexSwitchedOff(FeatureSwitches features) {
        // As Zoom's: availability still answers, and the webhook stays on, since Webex disables a
        // webhook that keeps failing.
        return switchedOffUnless(
                features.webex(), "webexSwitchedOff", Set.of(WebexController.AVAILABILITY_PATH), "/api/webex/*");
    }

    @Bean
    FilterRegistrationBean<Filter> maintenanceSwitchedOff(FeatureSwitches features) {
        // The reads only: aborting an unfinished upload is upload recovery and stays.
        return switchedOffUnless(
                features.maintenance(),
                "maintenanceSwitchedOff",
                S3Controller.BASE + S3Controller.UNFINISHED_UPLOADS,
                S3Controller.BASE + S3Controller.UNFINISHED_UPLOAD_PARTS,
                S3Controller.BASE + S3Controller.BUCKET_EXPOSURE,
                S3Controller.BASE + S3Controller.BUCKET_SIZE,
                S3Controller.BASE + S3Controller.BUCKET_HISTORY_SIZE,
                S3Controller.BASE + S3Controller.BUCKET_METRICS);
    }

    private static FilterRegistrationBean<Filter> switchedOffUnless(boolean on, String name, String... paths) {
        return switchedOffUnless(on, name, Set.of(), paths);
    }

    private static FilterRegistrationBean<Filter> switchedOffUnless(
            boolean on, String name, Set<String> passedThrough, String... paths) {
        var registration = SwitchedOffEndpointFilter.registration(name, passedThrough, paths);
        registration.setEnabled(!on);
        return registration;
    }
}
