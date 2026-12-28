package com.streamvessel.be.provider;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.streamvessel.be.feature.FeatureSwitchConfiguration;
import com.streamvessel.be.feature.FeatureSwitches;
import com.streamvessel.be.security.SignInMethodConfiguration;
import com.streamvessel.be.security.otp.EmailLoginConfiguration;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.boot.test.context.assertj.AssertableApplicationContext;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.boot.web.servlet.FilterRegistrationBean;
import org.springframework.core.env.MapPropertySource;
import org.springframework.core.env.StandardEnvironment;
import org.springframework.core.env.SystemEnvironmentPropertySource;

/** Start-up with each provider setting {@link DedicatedInstallCheck} refuses, and the ones it allows. */
class DedicatedInstallCheckTest {

    private static final String DEDICATED = "provider.dedicated=true";
    private static final String NO_EMAIL_LOGIN = EmailLoginConfiguration.ENABLED_PROPERTY + "=false";

    /** The switch every provider setting needs. */
    private static final String ENTERPRISE = "app.enterprise.enabled=true";

    private final ApplicationContextRunner runner = new ApplicationContextRunner()
            .withUserConfiguration(
                    DedicatedInstallConfiguration.class,
                    AcceptsBridgeSettings.class,
                    EmailLoginConfiguration.class,
                    SignInMethodConfiguration.class,
                    FeatureSwitchConfiguration.class);

    private static boolean switchedOn(AssertableApplicationContext context, String registration) {
        return context.getBean(registration, FilterRegistrationBean.class).isEnabled();
    }

    /** Start-up with these settings fails, naming each of the expected problems. */
    private void refusesToStart(List<String> settings, String... expectedProblems) {
        runner.withPropertyValues(ENTERPRISE)
                .withPropertyValues(settings.toArray(String[]::new))
                .run(context -> {
                    var failure = assertThat(context).hasFailed().getFailure().rootCause();
                    for (String problem : expectedProblems) {
                        failure.hasMessageContaining(problem);
                    }
                });
    }

    @Test
    void theSharedInstallStartsWithEveryLoginOn() {
        runner.withPropertyValues(
                        "spring.security.oauth2.client.registration.google.client-id=test",
                        "spring.security.oauth2.client.registration.github.client-id=test")
                .run(context -> {
                    assertThat(context).hasNotFailed();
                    assertThat(switchedOn(context, "emailLoginSwitchedOff")).isFalse();
                    assertThat(switchedOn(context, "sharingSwitchedOff")).isFalse();
                });
    }

    // A templated value of only commas or spaces names no host.
    @ParameterizedTest
    @ValueSource(strings = {",", " ", " , "})
    void aSharedInstallStartsWithOnlyBlankStorageHosts(String hosts) {
        runner.withPropertyValues("provider.storage-hosts=" + hosts)
                .run(context -> assertThat(context).hasNotFailed());
    }

    // What application.properties hands the shared install when no provider variable is set.
    @Test
    void theSharedInstallStartsWithTheProviderSettingsBlank() {
        runner.withPropertyValues(
                        "provider.storage-hosts=", "provider.branding.logo-url=", "provider.branding.console-url=")
                .run(context -> {
                    assertThat(context).hasNotFailed();
                    assertThat(context.getBean(ProviderProperties.class).storageHosts())
                            .isEmpty();
                });
    }

    @Test
    void aDedicatedInstallStartsWithEveryOtherLoginOff() {
        runner.withPropertyValues(
                        ENTERPRISE, DEDICATED, NO_EMAIL_LOGIN, "provider.storage-hosts=s3.provider.test,10.0.0.7,")
                .run(context -> {
                    assertThat(context).hasNotFailed();
                    assertThat(switchedOn(context, "emailLoginSwitchedOff")).isTrue();
                });
    }

    // A dedicated install leaves each feature to its own switch.
    @Test
    void aDedicatedInstallSwitchesNoFeatureOffByItself() {
        runner.withPropertyValues(ENTERPRISE, DEDICATED, NO_EMAIL_LOGIN)
                .run(context -> assertThat(context.getBean(FeatureSwitches.class))
                        .isEqualTo(new FeatureSwitches(true, true, true, false, false, true, true, true)));
    }

    // Adding a public link makes a share, which grants nothing while sharing is off.
    @Test
    void sharingOffRefusesAddingAPublicLink() {
        runner.withPropertyValues("app.share.enabled=no")
                .run(context -> assertThat(context.getBean("sharingSwitchedOff", FilterRegistrationBean.class)
                                .getUrlPatterns())
                        .contains("/api/public-links/added"));
    }

    // The provider's webhook stays on: Zoom's carries app_deauthorized, and a failing one is disabled.
    @Test
    void aSwitchedOffConnectorKeepsItsProviderWebhook() {
        runner.withPropertyValues("app.zoom.enabled=false", "app.webex.enabled=false")
                .run(context -> {
                    assertThat(context.getBean("zoomSwitchedOff", FilterRegistrationBean.class)
                                    .getUrlPatterns())
                            .containsExactly("/api/zoom/*");
                    assertThat(context.getBean("webexSwitchedOff", FilterRegistrationBean.class)
                                    .getUrlPatterns())
                            .containsExactly("/api/webex/*");
                });
    }

    // The switches read yes, on and 1 as the check does, or a passing install keeps email login.
    @ParameterizedTest
    @ValueSource(strings = {"on", "yes", "1", "TRUE"})
    void theSwitchesReadEverySpellingTheCheckAccepts(String on) {
        String off = on.equals("1") ? "0" : on.equals("on") ? "off" : on.equals("yes") ? "no" : "FALSE";
        runner.withPropertyValues(
                        ENTERPRISE,
                        "provider.dedicated=" + on,
                        EmailLoginConfiguration.ENABLED_PROPERTY + "=" + off,
                        "app.share.enabled=" + off,
                        "app.maintenance.enabled=" + off)
                .run(context -> {
                    assertThat(context).hasNotFailed();
                    assertThat(switchedOn(context, "emailLoginSwitchedOff")).isTrue();
                    assertThat(switchedOn(context, "sharingSwitchedOff")).isTrue();
                    assertThat(switchedOn(context, "maintenanceSwitchedOff")).isTrue();
                });
    }

    @ParameterizedTest
    @ValueSource(strings = {"google", "github", "keycloak"})
    void aDedicatedInstallRefusesToStartBesideASocialLogin(String registration) {
        refusesToStart(
                List.of(
                        DEDICATED,
                        NO_EMAIL_LOGIN,
                        "spring.security.oauth2.client.registration." + registration + ".client-id=test"),
                "a dedicated install cannot run beside sign-in with " + registration);
    }

    @Test
    void findsASocialLoginSetFromAnEnvironmentVariable() {
        var environment = new StandardEnvironment();
        environment
                .getPropertySources()
                .addFirst(new MapPropertySource("settings", Map.of(EmailLoginConfiguration.ENABLED_PROPERTY, "false")));
        // Boot maps environment variable names only for a source of this name.
        environment
                .getPropertySources()
                .addFirst(new SystemEnvironmentPropertySource(
                        StandardEnvironment.SYSTEM_ENVIRONMENT_PROPERTY_SOURCE_NAME,
                        Map.of("SPRING_SECURITY_OAUTH2_CLIENT_REGISTRATION_GOOGLE_CLIENTID", "test")));
        var dedicated = new ProviderProperties(
                true, List.of(), null, TestProviderProperties.noBranding(), TestProviderProperties.bridge(false));

        assertThatThrownBy(() -> DedicatedInstallCheck.check(dedicated, new AcceptsBridgeSettings(), environment))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("cannot run beside sign-in with google");
    }

    @Test
    void aDedicatedInstallRefusesToStartWithEmailLoginLeftOn() {
        refusesToStart(List.of(DEDICATED), "a dedicated install cannot run beside sign-in by email");
    }

    @Test
    void aDedicatedInstallStartsWithAStorageEndpoint() {
        runner.withPropertyValues(
                        ENTERPRISE,
                        DEDICATED,
                        NO_EMAIL_LOGIN,
                        "provider.storage-endpoint=https://s3.provider.test:9000")
                .run(context -> assertThat(context).hasNotFailed());
    }

    @Test
    void theSharedInstallRefusesToStartWithAStorageEndpoint() {
        refusesToStart(
                List.of("provider.storage-endpoint=https://s3.provider.test"),
                "provider.storage-endpoint is for federated connections");
    }

    @ParameterizedTest
    @ValueSource(strings = {"s3.provider.test", "ftp://s3.provider.test", "https://"})
    void refusesAStorageEndpointThatIsNotAWebUrl(String endpoint) {
        refusesToStart(
                List.of(DEDICATED, NO_EMAIL_LOGIN, "provider.storage-endpoint=" + endpoint),
                "provider.storage-endpoint must be an absolute http or https URL");
    }

    @Test
    void theSharedInstallRefusesToStartWithProviderStorageHosts() {
        refusesToStart(List.of("provider.storage-hosts=s3.provider.test"), "only a dedicated install");
    }

    @ParameterizedTest
    @ValueSource(
            strings = {
                "https://s3.provider.test",
                "s3.provider.test:9000",
                "*.provider.test",
                "s3.provider.test/x",
                "[fd00::10]"
            })
    void refusesAStorageHostThatIsNotABareHostName(String host) {
        refusesToStart(List.of(DEDICATED, NO_EMAIL_LOGIN, "provider.storage-hosts=" + host), "bare host names");
    }

    @Test
    void aDedicatedInstallRefusesToStartWithEveryPrivateAddressAllowed() {
        refusesToStart(
                List.of(DEDICATED, NO_EMAIL_LOGIN, "app.storage.allow-private-endpoints=true"),
                "cannot set app.storage.allow-private-endpoints");
    }

    @ParameterizedTest
    @ValueSource(
            strings = {
                "provider.branding.logo-url=javascript:alert(1)",
                "provider.branding.console-url=/buckets",
                "provider.branding.colors.primary=red",
                "provider.branding.colors.accent=#12345",
            })
    void refusesBrandingTheWebAppCouldNotUse(String setting) {
        runner.withPropertyValues(ENTERPRISE, DEDICATED, NO_EMAIL_LOGIN, setting)
                .run(context -> assertThat(context).hasFailed());
    }

    @Test
    void bridgeModeIsOffByDefault() {
        runner.withPropertyValues(ENTERPRISE, DEDICATED, NO_EMAIL_LOGIN)
                .run(context -> assertThat(context.getBean(ProviderProperties.class)
                                .bridge()
                                .enabled())
                        .isFalse());
    }

    // The settings would bind as on while the condition on the bridge beans reads them as off.
    @ParameterizedTest
    @ValueSource(strings = {"on", "yes", "1"})
    void refusesBridgeModeInASpellingItsBeansDoNotRead(String on) {
        refusesToStart(
                List.of(DEDICATED, NO_EMAIL_LOGIN, "provider.bridge.enabled=" + on),
                "(PROVIDER_BRIDGE_ENABLED) turns bridge mode on only as true; got '" + on + "'");
    }

    @ParameterizedTest
    @ValueSource(strings = {"true", "TRUE"})
    void startsInBridgeModeInASpellingItsBeansRead(String on) {
        runner.withPropertyValues(ENTERPRISE, DEDICATED, NO_EMAIL_LOGIN, "provider.bridge.enabled=" + on)
                .run(context -> assertThat(context).hasNotFailed());
    }

    @Test
    void theSignerIsNotCheckedWhileBridgeModeIsOff() {
        runner.withPropertyValues(ENTERPRISE, DEDICATED, NO_EMAIL_LOGIN, "provider.bridge.signer.token-lifetime=1h")
                .run(context -> assertThat(context).hasNotFailed());
    }

    @ParameterizedTest
    @ValueSource(
            strings = {
                "provider.dedicated=true",
                "provider.bridge.enabled=true",
                "provider.storage-hosts=s3.provider.test",
                "provider.storage-endpoint=https://s3.provider.test",
                "provider.branding.name=Acme Cloud",
                "provider.branding.logo-url=https://console.provider.test/logo.svg",
                "provider.branding.console-url=https://console.provider.test/buckets",
                "provider.branding.colors.primary=#1a73e8",
                "provider.branding.colors.accent=#fbbc04",
            })
    void everyProviderSettingNeedsTheEnterpriseSwitch(String setting) {
        runner.withPropertyValues(NO_EMAIL_LOGIN, setting)
                .run(context -> assertThat(context)
                        .hasFailed()
                        .getFailure()
                        .rootCause()
                        .hasMessageContaining("APP_ENTERPRISE_ENABLED")
                        .hasMessageContaining("LICENSE_ENTERPRISE"));
    }

    // Else such a build would start with a sign-in page nobody can sign in on, and no bridge-mode checks.
    @Test
    void aBuildWithoutTheEnterpriseCodeRefusesProviderSettingsEvenWithTheSwitchOn() {
        new ApplicationContextRunner()
                .withUserConfiguration(DedicatedInstallConfiguration.class)
                .withPropertyValues(ENTERPRISE, DEDICATED, NO_EMAIL_LOGIN)
                .run(context -> assertThat(context)
                        .hasFailed()
                        .getFailure()
                        .rootCause()
                        .hasMessageContaining("which this build lacks"));
    }

    @Test
    void theSwitchAloneChangesNothing() {
        runner.withPropertyValues(ENTERPRISE).run(context -> {
            assertThat(context).hasNotFailed();
            assertThat(switchedOn(context, "emailLoginSwitchedOff")).isFalse();
        });
    }

    /** Stands for the Enterprise code, whose own checks are tested in ee/. */
    static class AcceptsBridgeSettings implements BridgeSettingsCheck {
        @Override
        public void check(ProviderProperties provider, List<String> problems) {}
    }
}
