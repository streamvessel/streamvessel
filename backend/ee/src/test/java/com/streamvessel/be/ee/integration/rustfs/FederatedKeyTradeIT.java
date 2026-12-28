package com.streamvessel.be.ee.integration.rustfs;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.streamvessel.be.StreamVesselApplication;
import com.streamvessel.be.ee.provider.federation.FederatedSignInRequiredException;
import com.streamvessel.be.ee.provider.lookup.FederatedAccessRevokedException;
import com.streamvessel.be.ee.provider.signer.TokenPurpose;
import com.streamvessel.be.ee.service.FederatedKeys;
import com.streamvessel.be.ee.service.TradedKeys;
import com.streamvessel.be.provider.federation.TestFederatedConnections;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.security.identity.UserIdentity;
import com.streamvessel.be.security.identity.UserIdentityRepository;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.storage.BucketInfo;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import java.net.URI;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import org.assertj.core.data.Offset;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.test.util.TestSocketUtils;
import software.amazon.awssdk.auth.credentials.AwsCredentials;
import software.amazon.awssdk.auth.credentials.AwsSessionCredentials;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.sts.model.Credentials;

/**
 * The trade for a provider console user's keys, against a real RustFS that trusts this app's
 * signer. Stream Vessel's storage calls run in a second context in the worker role, on the same
 * database and so the same signing keys: the worker trades, as it must for background jobs. Each
 * test has users of its own, so none depends on another's order.
 */
class FederatedKeyTradeIT extends AbstractBridgeModeIT {

    /** The policy the lookup's own token names, as {@code provider.bridge.lookup.policy}. */
    private static final String LOOKUP_POLICY = "trade-lookup-only";

    /** The users, each with a policy on a bucket of their own. */
    private static final String ALICE = "fed-alice";

    private static final String BOB = "fed-bob";
    private static final String CAROL = "fed-carol";
    private static final String ERIN = "fed-erin";
    /** Also holds the lookup policy, which grants admin reads. */
    private static final String FRANK = "fed-frank";

    private static final long ALICE_ID = 9001;
    private static final long BOB_ID = 9002;
    private static final long CAROL_ID = 9003;
    private static final long DAVE_ID = 9004;
    private static final long ERIN_ID = 9005;
    private static final long FRANK_ID = 9006;

    private ConfigurableApplicationContext worker;
    private S3ClientProvider storage;
    private FederatedKeys federatedKeys;
    private String issuer;

    @BeforeAll
    void createUsersAndStartTheWorker() {
        issuer = RustFsSupport.endpoint(rustFs);
        try (RustFsAdmin root = RustFsSupport.rootAdmin(rustFs);
                S3Client rootS3 = RustFsSupport.rootS3(rustFs)) {
            assertOk(root.addPolicy(LOOKUP_POLICY, RustFsAdmin.LOOKUP_POLICY_DOCUMENT));
            for (String user : List.of(ALICE, BOB, CAROL, ERIN, FRANK)) {
                rootS3.createBucket(create -> create.bucket(bucketOf(user)));
                assertOk(root.addPolicy(policyOf(user), RustFsAdmin.bucketPolicy(bucketOf(user))));
                assertOk(root.addUser(user, user + "-secret"));
                assertOk(root.attachPolicyToUser(policyOf(user), user));
            }
            assertOk(root.attachPolicyToUser(policyOf(FRANK) + "," + LOOKUP_POLICY, FRANK));
        }
        worker = new SpringApplicationBuilder(StreamVesselApplication.class)
                .profiles("worker", "dedicated-install")
                // Arguments, not properties(): those are defaults, which the profile's file overrides.
                .run(workerSettings());
        storage = worker.getBean(S3ClientProvider.class);
        federatedKeys = worker.getBean(FederatedKeys.class);
        UserIdentityRepository identities = worker.getBean(UserIdentityRepository.class);
        identities.save(identity(ALICE_ID, ALICE));
        identities.save(identity(BOB_ID, BOB));
        identities.save(identity(CAROL_ID, CAROL));
        identities.save(identity(ERIN_ID, ERIN));
        identities.save(identity(FRANK_ID, FRANK));
    }

    private String[] workerSettings() {
        String host = URI.create(issuer).getHost();
        return new String[] {
            "--spring.datasource.driver-class-name=org.postgresql.Driver",
            "--spring.datasource.url=" + POSTGRES.getJdbcUrl(),
            "--spring.datasource.username=" + POSTGRES.getUsername(),
            "--spring.datasource.password=" + POSTGRES.getPassword(),
            // The server context's Flyway already built the schema.
            "--spring.flyway.enabled=false",
            "--spring.jpa.hibernate.ddl-auto=validate",
            "--app.password=test-password",
            "--server.port=" + TestSocketUtils.findAvailableTcpPort(),
            "--management.server.port=0",
            "--transfer.worker.poll-interval=1s",
            "--provider.bridge.signer.issuer=" + ISSUER,
            "--provider.bridge.signer.audience=" + RustFsSupport.CLIENT_ID,
            "--provider.bridge.lookup.endpoint=" + issuer,
            "--provider.bridge.lookup.policy=" + LOOKUP_POLICY,
            "--provider.storage-hosts=" + host,
            "--provider.storage-endpoint=" + issuer
        };
    }

    @AfterAll
    void stopTheWorker() {
        if (worker != null) {
            worker.close();
        }
    }

    @Test
    void theWorkerTradesForAUsersKeysWithOnlyTheirRights() {
        StorageGateway alice = storage.getStorageGateway(federated(ALICE_ID), null);

        assertThat(alice.listBuckets()).extracting(BucketInfo::name).containsExactly(bucketOf(ALICE));
        assertThat(alice.listKeys(bucketOf(ALICE), "")).isEmpty();
        assertThatThrownBy(() -> alice.listKeys(bucketOf(BOB), ""))
                .isInstanceOfSatisfying(
                        StorageException.class,
                        refused -> assertThat(refused.getErrorCode()).isEqualTo("AccessDenied"));
        assertThat(federatedKeys.holdsKeysFor(ALICE_ID)).isTrue();
    }

    /** The S3-only cap on every user trade: a policy that also grants admin reads does not reach the admin API. */
    @Test
    void aUsersKeysNeverReachTheAdminApi() {
        AwsCredentials frank =
                storage.credentialsFor(federated(FRANK_ID)).provider().resolveCredentials();

        try (RustFsAdmin admin = new RustFsAdmin(issuer, (AwsSessionCredentials) frank)) {
            RustFsAdmin.Answer refused = admin.userInfo(FRANK);
            assertThat(refused.status()).as(refused.body()).isEqualTo(403);
        }
        assertThat(storage.getStorageGateway(federated(FRANK_ID), null).listBuckets())
                .extracting(BucketInfo::name)
                .containsExactly(bucketOf(FRANK));
    }

    @Test
    void twoUsersNeverShareKeys() {
        S3ClientProvider.ConnectionCredentials aliceKeys = storage.credentialsFor(federated(ALICE_ID));
        S3ClientProvider.ConnectionCredentials bobKeys = storage.credentialsFor(federated(BOB_ID));

        assertThat(aliceKeys.provider().resolveCredentials().accessKeyId())
                .isNotEqualTo(bobKeys.provider().resolveCredentials().accessKeyId());
        assertThat(storage.getStorageGateway(federated(BOB_ID), null).listBuckets())
                .extracting(BucketInfo::name)
                .containsExactly(bucketOf(BOB));
        assertThat(storage.getStorageGateway(federated(ALICE_ID), null).listBuckets())
                .extracting(BucketInfo::name)
                .containsExactly(bucketOf(ALICE));
    }

    @Test
    void aUserWithNoIdentityMustSignInAgain() {
        assertThatThrownBy(() ->
                        storage.getStorageGateway(federated(DAVE_ID), null).listBuckets())
                .isInstanceOf(FederatedSignInRequiredException.class);
        assertThat(federatedKeys.holdsKeysFor(DAVE_ID)).isFalse();
    }

    /**
     * Disabling a user stops the next trade, not the keys already traded: they work at RustFS until
     * they expire, which is the cut-off ee/docs/design-notes/federated-connections.md states.
     */
    @Test
    void aDisabledUserIsRefusedAtTheNextTradeWhileTheirLastKeysRunOut() {
        S3ConnectionEntity carol = federated(CAROL_ID);
        AwsCredentials traded = storage.credentialsFor(carol).provider().resolveCredentials();
        try (RustFsAdmin root = RustFsSupport.rootAdmin(rustFs)) {
            assertOk(root.setUserStatus(CAROL, "disabled"));
        }

        try (S3Client withTradedKeys = RustFsSupport.s3(rustFs, traded)) {
            assertThat(withTradedKeys
                            .listObjectsV2(list -> list.bucket(bucketOf(CAROL)))
                            .sdkHttpResponse()
                            .isSuccessful())
                    .isTrue();
        }
        federatedKeys.forget(CAROL_ID);
        assertThatThrownBy(() -> storage.getStorageGateway(carol, null).listBuckets())
                .isInstanceOfSatisfying(
                        FederatedAccessRevokedException.class,
                        revoked -> assertThat(revoked.getReason())
                                .isEqualTo(FederatedAccessRevokedException.Reason.USER_DISABLED));
        assertThat(federatedKeys.holdsKeysFor(CAROL_ID)).isFalse();
    }

    @Test
    void anStsThatDoesNotAnswerIsStorageUnreachable() {
        S3ConnectionEntity erin = federated(ERIN_ID);
        URI rustFsAddress = URI.create(issuer);
        erin.setServiceEndpoint("http://" + rustFsAddress.getHost() + ":" + TestSocketUtils.findAvailableTcpPort());

        assertThatThrownBy(() -> storage.getStorageGateway(erin, null).listBuckets())
                .isInstanceOfSatisfying(StorageException.class, unanswered -> {
                    assertThat(unanswered.getKind()).isEqualTo(StorageException.Kind.CLIENT);
                    assertThat(unanswered.getFailedService()).isEqualTo(StorageException.FailedService.STS);
                    assertThat(unanswered.noAnswerCode()).isEqualTo("StorageUnreachable");
                });
    }

    /**
     * What RustFS 1.0.6 does with {@code DurationSeconds}: it clamps it to 900–43200 seconds, and the
     * keys outlast the token's own five minutes. So the trade asks for the floor,
     * {@link TradedKeys#KEY_LIFETIME}.
     */
    @Test
    void rustFsClampsTheKeyLifetimeWhateverTheTokenSays() {
        Instant tokenExpires = clock.instant().plus(Duration.ofMinutes(5));

        assertThat(lifetimeAskingFor(60)).as("asked for 60 s").isCloseTo(900, within());
        assertThat(lifetimeAskingFor((int) TradedKeys.KEY_LIFETIME.toSeconds()))
                .as("asked for 900 s")
                .isCloseTo(900, within());
        assertThat(lifetimeAskingFor(3600)).as("asked for 3600 s").isCloseTo(3600, within());
        assertThat(lifetimeAskingFor(50_000)).as("asked for 50000 s").isCloseTo(43_200, within());
        assertThat(Instant.now().plusSeconds(lifetimeAskingFor(900))).isAfter(tokenExpires);
    }

    private long lifetimeAskingFor(int seconds) {
        String token = signer.sign(ALICE, List.of(policyOf(ALICE)), TokenPurpose.BACKGROUND_JOB)
                .token();
        Instant asked = Instant.now();
        Credentials keys = sts.assumeRoleWithWebIdentity(RustFsSupport.tradeRequest(token).toBuilder()
                        .durationSeconds(seconds)
                        .build())
                .credentials();
        return Duration.between(asked, keys.expiration()).toSeconds();
    }

    private static Offset<Long> within() {
        return Offset.offset(60L);
    }

    /** RustFS is both the issuer and the endpoint here; a chosen region skips region probing. */
    private S3ConnectionEntity federated(long userId) {
        S3ConnectionEntity connection = TestFederatedConnections.federated(userId, issuer);
        connection.setIdentityIssuer(issuer);
        connection.setRegion("us-east-1");
        return connection;
    }

    private UserIdentity identity(long userId, String username) {
        UserIdentity identity = new UserIdentity();
        identity.setIssuer(issuer);
        identity.setSubject(username);
        identity.setUserId(userId);
        identity.setCreatedAt(Instant.now());
        return identity;
    }

    private static String bucketOf(String user) {
        return user + "-bucket";
    }

    private static String policyOf(String user) {
        return user + "-files";
    }

    private static void assertOk(RustFsAdmin.Answer answer) {
        assertThat(answer.status()).as(answer.body()).isEqualTo(200);
    }
}
