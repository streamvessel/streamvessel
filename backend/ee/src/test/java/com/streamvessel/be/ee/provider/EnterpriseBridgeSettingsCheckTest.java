package com.streamvessel.be.ee.provider;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.streamvessel.be.feature.FeatureSwitchConfiguration;
import com.streamvessel.be.provider.DedicatedInstallCheck;
import com.streamvessel.be.provider.DedicatedInstallConfiguration;
import com.streamvessel.be.provider.ProviderProperties;
import com.streamvessel.be.provider.TestProviderProperties;
import com.streamvessel.be.security.SignInMethodConfiguration;
import com.streamvessel.be.security.otp.EmailLoginConfiguration;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.boot.context.properties.bind.Binder;
import org.springframework.boot.env.PropertiesPropertySourceLoader;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.core.env.MapPropertySource;
import org.springframework.core.env.StandardEnvironment;
import org.springframework.core.io.FileSystemResource;

/** Start-up in bridge mode, with each setting it refuses and the ones it allows. */
class EnterpriseBridgeSettingsCheckTest {

    private static final String ENTERPRISE = "app.enterprise.enabled=true";
    private static final String DEDICATED = "provider.dedicated=true";
    private static final String NO_EMAIL_LOGIN = EmailLoginConfiguration.ENABLED_PROPERTY + "=false";

    private static final String BRIDGE = "provider.bridge.enabled=true";
    private static final String ISSUER =
            "provider.bridge.signer.issuer=https://console.provider.test/be/provider/issuer";
    private static final String AUDIENCE = "provider.bridge.signer.audience=stream-vessel";

    /** The provider's storage address, on a host listed in provider.storage-hosts, and the console's pickup page. */
    private static final List<String> LOOKUP_AND_SIGN_IN = List.of(
            "provider.bridge.lookup.endpoint=https://s3.provider.test",
            "provider.storage-hosts=s3.provider.test",
            "provider.bridge.sign-in.pickup-page=https://console.provider.test/stream-vessel/pickup.html",
            "provider.bridge.sign-in.watcher-page=https://console.provider.test/stream-vessel/watcher.html");

    private final ApplicationContextRunner runner = new ApplicationContextRunner()
            .withUserConfiguration(
                    DedicatedInstallConfiguration.class,
                    TestProviderStorageFacts.class,
                    EnterpriseBridgeSettingsCheck.class,
                    EmailLoginConfiguration.class,
                    SignInMethodConfiguration.class,
                    FeatureSwitchConfiguration.class);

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
    void bridgeModeStartsInADedicatedInstallWithNoOtherLogin() {
        runner.withPropertyValues(ENTERPRISE, BRIDGE, DEDICATED, NO_EMAIL_LOGIN, ISSUER, AUDIENCE)
                .withPropertyValues(LOOKUP_AND_SIGN_IN.toArray(String[]::new))
                .run(context -> assertThat(context).hasNotFailed());
    }

    @Test
    void rootIsOffByDefaultAndNamedByItsSetting() {
        runner.withPropertyValues(ENTERPRISE, BRIDGE, DEDICATED, NO_EMAIL_LOGIN, ISSUER, AUDIENCE)
                .withPropertyValues(LOOKUP_AND_SIGN_IN.toArray(String[]::new))
                .run(context -> {
                    var root = context.getBean(BridgeSettings.class).root();
                    assertThat(root.signsIn()).isFalse();
                    assertThat(root.policy()).isEqualTo("readwrite");
                });
        runner.withPropertyValues(ENTERPRISE, BRIDGE, DEDICATED, NO_EMAIL_LOGIN, ISSUER, AUDIENCE)
                .withPropertyValues(LOOKUP_AND_SIGN_IN.toArray(String[]::new))
                .withPropertyValues("provider.bridge.root.username=rustfsadmin")
                .run(context -> {
                    assertThat(context).hasNotFailed();
                    var root = context.getBean(BridgeSettings.class).root();
                    assertThat(root.isRoot("rustfsadmin")).isTrue();
                    assertThat(root.isRoot("carol")).isFalse();
                });
    }

    @ParameterizedTest
    @ValueSource(strings = {"rustfs\u0001admin", "rustfs\tadmin"})
    void refusesARootNameThatIsNotExact(String name) {
        refusesToStart(
                List.of(BRIDGE, DEDICATED, NO_EMAIL_LOGIN, "provider.bridge.root.username=" + name),
                "provider.bridge.root.username must be root's name exactly");
    }

    @Test
    void refusesRootWithNoPolicy() {
        refusesToStart(
                List.of(
                        BRIDGE,
                        DEDICATED,
                        NO_EMAIL_LOGIN,
                        "provider.bridge.root.username=rustfsadmin",
                        "provider.bridge.root.policy="),
                "provider.bridge.root.policy must name");
        refusesToStart(
                List.of(
                        BRIDGE,
                        DEDICATED,
                        NO_EMAIL_LOGIN,
                        "provider.bridge.root.username=rustfsadmin",
                        "provider.bridge.root.policy=read\u0001write"),
                "provider.bridge.root.policy must name");
    }

    @Test
    void theSignerDefaultsToFiveMinuteTokensNamingPoliciesInThePolicyClaim() {
        runner.withPropertyValues(ENTERPRISE, BRIDGE, DEDICATED, NO_EMAIL_LOGIN, ISSUER, AUDIENCE)
                .withPropertyValues(LOOKUP_AND_SIGN_IN.toArray(String[]::new))
                .run(context -> {
                    var signer = context.getBean(BridgeSettings.class).signer();
                    assertThat(signer.tokenLifetime()).isEqualTo(Duration.ofMinutes(5));
                    assertThat(signer.policyClaim()).isEqualTo("policy");
                    assertThat(signer.keyLifetime()).isEqualTo(Duration.ofDays(30));
                    assertThat(signer.publishAhead()).isEqualTo(Duration.ofHours(1));
                });
    }

    /** application.properties restates each default to map its variable; the two must agree. */
    @Test
    void theShippedPropertiesGiveTheSignerTheSameDefaults() throws Exception {
        var shipped = new PropertiesPropertySourceLoader()
                .load("application", new FileSystemResource("src/main/resources/application.properties"))
                .getFirst();
        var environment = new StandardEnvironment();
        environment.getPropertySources().addFirst(shipped);
        environment
                .getPropertySources()
                .addFirst(new MapPropertySource(
                        "required",
                        Map.of(
                                "provider.bridge.signer.issuer", "https://console.provider.test/be/provider/issuer",
                                "provider.bridge.signer.audience", "stream-vessel")));

        var bound = Binder.get(environment)
                .bind("provider.bridge", BridgeSettings.class)
                .get()
                .signer();

        runner.withPropertyValues(ENTERPRISE, BRIDGE, DEDICATED, NO_EMAIL_LOGIN, ISSUER, AUDIENCE)
                .withPropertyValues(LOOKUP_AND_SIGN_IN.toArray(String[]::new))
                .run(context -> assertThat(bound)
                        .isEqualTo(context.getBean(BridgeSettings.class).signer()));
    }

    @Test
    void bridgeModeRefusesToStartWithoutTheSignersIssuerAndAudience() {
        refusesToStart(
                List.of(BRIDGE, DEDICATED, NO_EMAIL_LOGIN),
                "provider.bridge.signer.issuer must be",
                "provider.bridge.signer.audience must name");
    }

    @ParameterizedTest
    @ValueSource(
            strings = {
                "provider.bridge.signer.issuer=https://console.provider.test/be/provider/issuer/",
                "provider.bridge.signer.issuer=https://console.provider.test/be/oauth",
                "provider.bridge.signer.issuer=console.provider.test/be/provider/issuer",
                "provider.bridge.signer.issuer=https://console.provider.test/be/provider/issuer?x=1",
                "provider.bridge.signer.token-lifetime=6m",
                "provider.bridge.signer.token-lifetime=0s",
                "provider.bridge.signer.token-lifetime=500ms",
                "provider.bridge.signer.policy-claim=",
                "provider.bridge.signer.policy-claim=groups",
                "provider.bridge.signer.policy-claim=aud",
                "provider.bridge.signer.publish-ahead=30d",
                "provider.bridge.signer.publish-ahead=119s",
            })
    void refusesASignerSettingThatWouldNotDoWhatItSays(String setting) {
        runner.withPropertyValues(ENTERPRISE, BRIDGE, DEDICATED, NO_EMAIL_LOGIN, ISSUER, AUDIENCE, setting)
                .withPropertyValues(LOOKUP_AND_SIGN_IN.toArray(String[]::new))
                .run(context -> assertThat(context)
                        .hasFailed()
                        .getFailure()
                        .rootCause()
                        .hasMessageContaining("provider.bridge.signer."));
    }

    // Written into every token as it is, so a stray space would make the storage fetch the wrong URL.
    @Test
    void refusesAnIssuerWithASurroundingSpace() {
        var signer = TestBridgeSettings.signer();
        var withSpace = new BridgeSettings.Signer(
                signer.issuer() + " ",
                signer.audience(),
                signer.tokenLifetime(),
                signer.policyClaim(),
                signer.keyLifetime(),
                signer.publishAhead());
        var bridge = new BridgeSettings(
                withSpace, TestBridgeSettings.lookup(), TestBridgeSettings.signIn(), TestBridgeSettings.noRoot());
        var provider = new ProviderProperties(
                true, List.of(), null, TestProviderProperties.noBranding(), new ProviderProperties.Bridge(true));
        var environment = new StandardEnvironment();
        environment
                .getPropertySources()
                .addFirst(new MapPropertySource("settings", Map.of(EmailLoginConfiguration.ENABLED_PROPERTY, "false")));

        assertThatThrownBy(() -> DedicatedInstallCheck.check(
                        provider,
                        new EnterpriseBridgeSettingsCheck(bridge, new TestProviderStorageFacts()),
                        environment))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("provider.bridge.signer.issuer must be");
    }

    @Test
    void bridgeModeRefusesToStartWithoutTheProvidersStorageAddress() {
        refusesToStart(List.of(BRIDGE, DEDICATED, NO_EMAIL_LOGIN), "provider.bridge.lookup.endpoint");
    }

    @Test
    void bridgeModeRefusesToStartWithABlankLookupPolicy() {
        refusesToStart(
                List.of(
                        BRIDGE,
                        DEDICATED,
                        NO_EMAIL_LOGIN,
                        LOOKUP_AND_SIGN_IN.getFirst(),
                        "provider.bridge.lookup.policy="),
                "provider.bridge.lookup.policy");
    }

    @Test
    void bridgeModeRefusesALookupHostItWouldNotTradeAt() {
        refusesToStart(
                List.of(
                        BRIDGE,
                        DEDICATED,
                        NO_EMAIL_LOGIN,
                        "provider.bridge.lookup.endpoint=https://admin.provider.test",
                        "provider.storage-hosts=s3.provider.test"),
                "must be one of provider.storage-hosts");
    }

    @ParameterizedTest
    @ValueSource(
            strings = {"s3.provider.test", "https://s3.provider.test/?region=x", "https://s3.provider.test/#admin"})
    void bridgeModeRefusesALookupEndpointTheAdminPathCannotFollow(String endpoint) {
        refusesToStart(
                List.of(BRIDGE, DEDICATED, NO_EMAIL_LOGIN, "provider.bridge.lookup.endpoint=" + endpoint),
                "provider.bridge.lookup.endpoint must be an absolute http or https URL with no query or fragment");
    }

    @Test
    void bridgeModeRefusesToStartWithoutThePickupPage() {
        refusesToStart(List.of(BRIDGE, DEDICATED, NO_EMAIL_LOGIN), "provider.bridge.sign-in.pickup-page");
    }

    @Test
    void bridgeModeRefusesToStartWithoutTheConsoleWatcher() {
        runner.withPropertyValues(ENTERPRISE, BRIDGE, DEDICATED, NO_EMAIL_LOGIN, ISSUER, AUDIENCE)
                .withPropertyValues(LOOKUP_AND_SIGN_IN.toArray(String[]::new))
                .withPropertyValues("provider.bridge.sign-in.watcher-page=")
                .run(context -> assertThat(context)
                        .hasFailed()
                        .getFailure()
                        .rootCause()
                        .hasMessageContaining("provider.bridge.sign-in.watcher-page"));
    }

    @Test
    void theSignInStateLastsFiveMinutesByDefault() {
        runner.withPropertyValues(ENTERPRISE, BRIDGE, DEDICATED, NO_EMAIL_LOGIN, ISSUER, AUDIENCE)
                .withPropertyValues(LOOKUP_AND_SIGN_IN.toArray(String[]::new))
                .run(context -> {
                    var signIn = context.getBean(BridgeSettings.class).signIn();
                    assertThat(signIn.stateLifetime()).isEqualTo(Duration.ofMinutes(5));
                });
    }

    @ParameterizedTest
    @ValueSource(
            strings = {
                "provider.bridge.sign-in.pickup-page=console.provider.test/pickup.html",
                "provider.bridge.sign-in.pickup-page=https://console.provider.test/pickup.html?x=1",
                "provider.bridge.sign-in.pickup-page=https://console.provider.test/pickup.html#state",
                "provider.bridge.sign-in.pickup-page=https://user@console.provider.test/pickup.html",
                "provider.bridge.sign-in.watcher-page=console.provider.test/watcher.html",
                "provider.bridge.sign-in.watcher-page=https://console.provider.test/watcher.html#x",
                "provider.bridge.sign-in.state-lifetime=1h",
                "provider.bridge.sign-in.state-lifetime=1s",
            })
    void refusesASignInSettingThatWouldNotDoWhatItSays(String setting) {
        runner.withPropertyValues(ENTERPRISE, BRIDGE, DEDICATED, NO_EMAIL_LOGIN, ISSUER, AUDIENCE)
                .withPropertyValues(LOOKUP_AND_SIGN_IN.toArray(String[]::new))
                .withPropertyValues(setting)
                .run(context -> assertThat(context)
                        .hasFailed()
                        .getFailure()
                        .rootCause()
                        .hasMessageContaining("provider.bridge.sign-in."));
    }

    // The signer must never be on in the shared Stream Vessel, even with every login off.
    @Test
    void bridgeModeRefusesToStartOutsideADedicatedInstall() {
        refusesToStart(
                List.of(BRIDGE, NO_EMAIL_LOGIN),
                "bridge mode (provider.bridge.enabled) runs only in a provider's dedicated");
    }

    @ParameterizedTest
    @ValueSource(strings = {"google", "github"})
    void bridgeModeRefusesToStartBesideASocialLogin(String registration) {
        refusesToStart(
                List.of(
                        BRIDGE,
                        DEDICATED,
                        NO_EMAIL_LOGIN,
                        "spring.security.oauth2.client.registration." + registration + ".client-id=test"),
                "bridge mode cannot run beside sign-in with " + registration);
    }

    @Test
    void bridgeModeRefusesToStartBesideEmailLogin() {
        refusesToStart(List.of(BRIDGE, DEDICATED), "bridge mode cannot run beside sign-in by email");
    }

    // The shared install's own settings: every login on, no dedicated install.
    @Test
    void bridgeModeRefusesToStartInTheSharedInstallAsItIsConfigured() {
        refusesToStart(
                List.of(BRIDGE, "spring.security.oauth2.client.registration.google.client-id=test"),
                "runs only in a provider's dedicated install",
                "cannot run beside sign-in with google",
                "cannot run beside sign-in by email");
    }
}
