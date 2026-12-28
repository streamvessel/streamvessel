package com.streamvessel.be.ee.integration.rustfs;

import static com.streamvessel.be.ee.integration.rustfs.RustFsSupport.CLIENT_ID;

import com.streamvessel.be.StreamVesselApplication;
import com.streamvessel.be.ee.provider.signer.IssuerController;
import com.streamvessel.be.ee.provider.signer.SigningKeyRepository;
import com.streamvessel.be.ee.provider.signer.SigningKeyring;
import com.streamvessel.be.ee.provider.signer.TestSigningKeys;
import com.streamvessel.be.ee.provider.signer.WebIdentityTokenSigner;
import com.streamvessel.be.integration.AbstractPostgresIT;
import com.streamvessel.be.util.MutableClock;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.TestInstance;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.context.annotation.Primary;
import org.springframework.test.annotation.DirtiesContext;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.aot.DisabledInAotMode;
import org.springframework.test.util.TestSocketUtils;
import org.testcontainers.containers.GenericContainer;
import software.amazon.awssdk.identity.spi.AwsSessionCredentialsIdentity;
import software.amazon.awssdk.services.sts.StsClient;
import software.amazon.awssdk.services.sts.model.AssumeRoleWithWebIdentityRequest;
import software.amazon.awssdk.services.sts.model.Credentials;
import software.amazon.awssdk.services.sts.model.StsException;

/**
 * This app in bridge mode on a fixed port, serving the token signer's issuer, and a RustFS of the
 * test class's own that trusts it: RustFS discovers the issuer through {@code
 * host.testcontainers.internal} and trades the tokens the real signer signs. See docs/testing.md.
 */
@SpringBootTest(classes = StreamVesselApplication.class, webEnvironment = SpringBootTest.WebEnvironment.DEFINED_PORT)
@ActiveProfiles({"flyway-it", "server", "dedicated-install"})
@Import(AbstractBridgeModeIT.Clocks.class)
@DirtiesContext
@DisabledInAotMode
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
abstract class AbstractBridgeModeIT extends AbstractPostgresIT {

    static final int PORT = TestSocketUtils.findAvailableTcpPort();
    static final String ISSUER =
            "http://" + RustFsSupport.HOST_ALIAS + ":" + PORT + "/be" + IssuerController.ISSUER_PATH;

    @DynamicPropertySource
    static void serveTheIssuerWhereRustFsLooks(DynamicPropertyRegistry registry) {
        registry.add("server.port", () -> PORT);
        registry.add("server.servlet.context-path", () -> "/be");
        registry.add("management.server.port", () -> 0);
        registry.add("provider.bridge.signer.issuer", () -> ISSUER);
        registry.add("provider.bridge.signer.audience", () -> CLIENT_ID);
    }

    @TestConfiguration
    static class Clocks {
        @Bean
        @Primary
        MutableClock signerClock() {
            return new MutableClock(Instant.now().truncatedTo(ChronoUnit.SECONDS));
        }
    }

    @Autowired
    WebIdentityTokenSigner signer;

    @Autowired
    SigningKeyring keyring;

    @Autowired
    SigningKeyRepository signingKeys;

    @Autowired
    MutableClock clock;

    GenericContainer<?> rustFs;
    StsClient sts;

    /** When RustFS started, and so first fetched the JWKS. */
    Instant rustFsStarted;

    /** Keys to publish before RustFS first fetches the JWKS; the first key is already there. */
    void publishBeforeRustFsStarts() {}

    @BeforeAll
    final void startRustFsTrustingThisApp() {
        signingKeys.deleteAll();
        TestSigningKeys.addFirstKey(keyring);
        publishBeforeRustFsStarts();
        rustFs = RustFsSupport.trusting(ISSUER, PORT);
        rustFsStarted = Instant.now();
        // RustFS checks exp against its own clock: sign from now, not from when the app booted.
        clock.advance(Duration.between(clock.instant(), Instant.now().truncatedTo(ChronoUnit.SECONDS)));
        sts = RustFsSupport.sts(rustFs);
    }

    /** Trades {@code request}; a refusal fails the test with RustFS's log, which says why. */
    Credentials trade(AssumeRoleWithWebIdentityRequest request) {
        try {
            return sts.assumeRoleWithWebIdentity(request).credentials();
        } catch (StsException refused) {
            throw new AssertionError(
                    "RustFS refused the trade: " + refused.getMessage() + "\n--- RustFS log tail ---\n"
                            + RustFsSupport.logTail(rustFs),
                    refused);
        }
    }

    /** The admin API, called with traded keys. */
    RustFsAdmin adminWith(Credentials keys) {
        return new RustFsAdmin(
                RustFsSupport.endpoint(rustFs),
                AwsSessionCredentialsIdentity.create(keys.accessKeyId(), keys.secretAccessKey(), keys.sessionToken()));
    }

    @AfterAll
    final void stopRustFs() {
        if (sts != null) {
            sts.close();
        }
        if (rustFs != null) {
            rustFs.stop();
        }
    }
}
