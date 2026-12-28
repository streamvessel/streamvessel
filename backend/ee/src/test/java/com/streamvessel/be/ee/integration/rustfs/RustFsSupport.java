package com.streamvessel.be.ee.integration.rustfs;

import com.streamvessel.be.ee.provider.signer.IssuerController;
import com.streamvessel.be.integration.MiniStackSupport;
import com.streamvessel.be.security.outbound.StorageEndpointPolicy;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.S3ClientProvider.ClientTimeouts;
import com.streamvessel.be.service.storage.GuardedHttp;
import java.net.URI;
import java.time.Duration;
import org.testcontainers.Testcontainers;
import org.testcontainers.containers.GenericContainer;
import org.testcontainers.containers.wait.strategy.Wait;
import org.testcontainers.utility.DockerImageName;
import software.amazon.awssdk.auth.credentials.AnonymousCredentialsProvider;
import software.amazon.awssdk.auth.credentials.AwsBasicCredentials;
import software.amazon.awssdk.auth.credentials.AwsCredentials;
import software.amazon.awssdk.auth.credentials.StaticCredentialsProvider;
import software.amazon.awssdk.core.checksums.RequestChecksumCalculation;
import software.amazon.awssdk.core.checksums.ResponseChecksumValidation;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.sts.StsClient;
import software.amazon.awssdk.services.sts.model.AssumeRoleWithWebIdentityRequest;

/**
 * RustFS for the provider console's tests: one plain container shared across the JVM (the
 * singleton-container pattern, as {@link MiniStackSupport}), and {@link #trusting} for a container
 * whose OpenID sign-in trusts an issuer a test serves, Stream Vessel's own token signer. RustFS
 * fetches that issuer's discovery document and JWKS through {@code host.testcontainers.internal},
 * and trades the tokens it signs for keys at its STS ({@code AssumeRoleWithWebIdentity} on the S3
 * port). See {@code docs/testing.md} for what each setting is for.
 */
public final class RustFsSupport {

    /** RustFS 1.0.6, pinned by digest so the console it embeds is pinned too; see docs/testing.md. */
    private static final DockerImageName IMAGE = DockerImageName.parse(
            "rustfs/rustfs@sha256:ee717072290bec9b11abfc0365f8310b00df1cd9b3639943edae47bdef05044a");

    private static final String ROOT_ACCESS_KEY = "harness-root";
    private static final String ROOT_SECRET_KEY = "harness-root-secret";

    /** The audience RustFS accepts; what the provider registers Stream Vessel as. */
    public static final String CLIENT_ID = "stream-vessel";

    /** The token claims that name policies and RustFS groups. */
    public static final String POLICY_CLAIM = "policy";

    public static final String GROUPS_CLAIM = "groups";

    /** The name a container knows the test JVM by. */
    public static final String HOST_ALIAS = "host.testcontainers.internal";

    private static final int S3_PORT = 9000;

    @SuppressWarnings("resource") // reaped by Ryuk at JVM exit, like every singleton container
    private static final GenericContainer<?> CONTAINER = container();

    static {
        CONTAINER.start();
    }

    private static GenericContainer<?> container() {
        return new GenericContainer<>(IMAGE)
                .withExposedPorts(S3_PORT)
                .withEnv("RUSTFS_ACCESS_KEY", ROOT_ACCESS_KEY)
                .withEnv("RUSTFS_SECRET_KEY", ROOT_SECRET_KEY)
                .withEnv("RUSTFS_ADDRESS", ":" + S3_PORT)
                .withEnv("RUSTFS_OBS_LOG_STDOUT_ENABLED", "true")
                .withEnv("RUSTFS_OBS_LOGGER_LEVEL", "info")
                .waitingFor(Wait.forHttp("/health/ready").forPort(S3_PORT).withStartupTimeout(Duration.ofMinutes(2)));
    }

    /**
     * Starts a container of its own whose OpenID sign-in trusts {@code issuer}, served by this JVM on
     * {@code issuerPort}. The issuer must already answer: RustFS discovers it while it boots. The
     * caller stops it.
     */
    @SuppressWarnings("resource") // the caller's to stop
    public static GenericContainer<?> trusting(String issuer, int issuerPort) {
        Testcontainers.exposeHostPorts(issuerPort);
        URI issuerUrl = URI.create(issuer);
        GenericContainer<?> trusting = container()
                .withEnv("RUSTFS_IDENTITY_OPENID_ENABLE", "on")
                .withEnv("RUSTFS_IDENTITY_OPENID_CONFIG_URL", issuer + IssuerController.DISCOVERY_DOCUMENT)
                .withEnv("RUSTFS_IDENTITY_OPENID_CLIENT_ID", CLIENT_ID)
                .withEnv("RUSTFS_IDENTITY_OPENID_CLAIM_NAME", POLICY_CLAIM)
                .withEnv("RUSTFS_IDENTITY_OPENID_GROUPS_CLAIM", GROUPS_CLAIM)
                // The signer's discovery document has no authorization endpoint; see provider-token-signer.md.
                .withEnv("RUSTFS_IDENTITY_OPENID_HIDE_FROM_UI", "on")
                .withEnv("RUSTFS_OUTBOUND_ALLOW_ORIGINS", issuerUrl.getScheme() + "://" + issuerUrl.getRawAuthority());
        trusting.start();
        return trusting;
    }

    private RustFsSupport() {}

    /** The shared container's S3 endpoint, which also answers STS and the admin API. */
    public static String endpoint() {
        return endpoint(CONTAINER);
    }

    public static String endpoint(GenericContainer<?> container) {
        return "http://" + container.getHost() + ":" + container.getMappedPort(S3_PORT);
    }

    /** Root's admin client on a container of its own; the caller closes it. */
    public static RustFsAdmin rootAdmin(GenericContainer<?> container) {
        return new RustFsAdmin(endpoint(container), ROOT_ACCESS_KEY, ROOT_SECRET_KEY);
    }

    /** Root's S3 client on a container of its own; the caller closes it. */
    public static S3Client rootS3(GenericContainer<?> container) {
        return s3(container, AwsBasicCredentials.create(ROOT_ACCESS_KEY, ROOT_SECRET_KEY));
    }

    /** The root account's own keys, for a test that signs in as root. */
    public static AwsBasicCredentials rootCredentials() {
        return AwsBasicCredentials.create(ROOT_ACCESS_KEY, ROOT_SECRET_KEY);
    }

    /** One per JVM, like the container: a client per call is a connection pool per call. */
    public static RustFsAdmin rootAdmin() {
        return RootClients.ADMIN;
    }

    public static S3Client rootS3() {
        return RootClients.S3;
    }

    /**
     * An S3 client on the settings production gives a custom endpoint: path-style, checksums only
     * when required, production's API timeouts, and an HTTP client from {@link GuardedHttp} (private
     * addresses allowed, as for every Testcontainers backend). Built by hand, so a test of RustFS itself
     * does not depend on {@link S3ClientProvider}; {@code SessionKeyPresignIT} goes through it.
     */
    public static S3Client s3(AwsCredentials credentials) {
        return s3(CONTAINER, credentials);
    }

    public static S3Client s3(GenericContainer<?> container, AwsCredentials credentials) {
        ClientTimeouts timeouts = ClientTimeouts.API;
        return S3Client.builder()
                .endpointOverride(URI.create(endpoint(container)))
                .region(S3ClientProvider.DEFAULT_REGION)
                .credentialsProvider(StaticCredentialsProvider.create(credentials))
                .forcePathStyle(true)
                .requestChecksumCalculation(RequestChecksumCalculation.WHEN_REQUIRED)
                .responseChecksumValidation(ResponseChecksumValidation.WHEN_REQUIRED)
                .overrideConfiguration(override -> override.apiCallTimeout(timeouts.apiCallTimeout())
                        .apiCallAttemptTimeout(timeouts.apiCallAttemptTimeout()))
                .httpClientBuilder(GuardedHttp.clientBuilder(new StorageEndpointPolicy(true)))
                .build();
    }

    /** RustFS's STS: unsigned, since the token is the proof, over the same guarded HTTP client. */
    public static StsClient sts(GenericContainer<?> container) {
        return StsClient.builder()
                .endpointOverride(URI.create(endpoint(container)))
                .region(S3ClientProvider.DEFAULT_REGION)
                .credentialsProvider(AnonymousCredentialsProvider.create())
                .httpClientBuilder(GuardedHttp.clientBuilder(new StorageEndpointPolicy(true)))
                .build();
    }

    /** How long the keys a test trades for last: RustFS's minimum. */
    public static final Duration TRADED_KEY_LIFETIME = Duration.ofMinutes(15);

    /** The trade of {@code token} at RustFS's STS; the role ARN is required by the API, unused by RustFS. */
    public static AssumeRoleWithWebIdentityRequest tradeRequest(String token) {
        return AssumeRoleWithWebIdentityRequest.builder()
                .roleArn("arn:aws:iam::000000000000:role/unused")
                .roleSessionName("harness")
                .webIdentityToken(token)
                .durationSeconds((int) TRADED_KEY_LIFETIME.toSeconds())
                .build();
    }

    /** The end of a container's log, for a failure message. */
    public static String logTail(GenericContainer<?> container) {
        String logs = container.getLogs();
        return logs.substring(Math.max(0, logs.length() - 4000));
    }

    private static final class RootClients {
        private static final RustFsAdmin ADMIN = new RustFsAdmin(endpoint(), ROOT_ACCESS_KEY, ROOT_SECRET_KEY);
        private static final S3Client S3 = s3(AwsBasicCredentials.create(ROOT_ACCESS_KEY, ROOT_SECRET_KEY));
    }
}
