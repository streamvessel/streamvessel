package com.streamvessel.be.ee.integration.rustfs;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.ee.provider.BridgeSettings;
import com.streamvessel.be.ee.provider.TestBridgeSettings;
import com.streamvessel.be.ee.provider.federation.FederatedConnectionService;
import com.streamvessel.be.ee.provider.lookup.FederatedAccessCheck;
import com.streamvessel.be.ee.provider.pickup.ConsoleSession;
import com.streamvessel.be.ee.provider.pickup.ConsoleSessionPickupService;
import com.streamvessel.be.ee.provider.pickup.PickupRefusedException;
import com.streamvessel.be.ee.provider.pickup.PickupRefusedException.Refusal;
import com.streamvessel.be.ee.provider.rustfs.RustFsStorageFacts;
import com.streamvessel.be.ee.provider.rustfs.lookup.RustFsLookup;
import com.streamvessel.be.ee.provider.rustfs.pickup.ConsoleAccountLookup;
import com.streamvessel.be.ee.provider.rustfs.pickup.RustFsConsoleSessionOwnerCheck;
import com.streamvessel.be.ee.provider.rustfs.pickup.TestRustFsSessionTokens;
import com.streamvessel.be.ee.provider.rustfs.pickup.WholeConsoleSessionCheck;
import com.streamvessel.be.ee.service.TradedKeys;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.security.identity.UserIdentityService;
import com.streamvessel.be.security.outbound.StorageEndpointPolicy;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.storage.GuardedHttp;
import com.streamvessel.be.util.Base64Url;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import software.amazon.awssdk.auth.credentials.AwsBasicCredentials;
import software.amazon.awssdk.auth.credentials.StaticCredentialsProvider;
import software.amazon.awssdk.services.sts.StsClient;
import software.amazon.awssdk.services.sts.model.Credentials;
import software.amazon.awssdk.services.sts.model.StsException;

/**
 * The RustFS half of the console sign-in against a real RustFS 1.0.6: a session made the way
 * its console's Key Login makes one (v0.1.41: {@code AssumeRole} with the user's own key, session
 * name {@code console}, 12 hours), asked whose it is with its own keys, then checked with the
 * lookup-only key. The HTTP half is {@code ConsoleSessionPickupTest}.
 */
class ConsoleSessionPickupIT extends AbstractBridgeModeIT {

    private static final String LOOKUP_POLICY = "lookup-only";
    private static final String READER = "pickup-reader";
    private static final String CAROL = "pickup-carol";
    private static final String CAROL_SECRET = "pickup-carol-secret";
    private static final String ERIN = "pickup-erin";
    private static final String ERIN_SECRET = "pickup-erin-secret";
    private static final String CAROLS_SERVICE_ACCOUNT = "pickupcarolsvc";
    private static final String CAROLS_SERVICE_SECRET = "pickup-carol-service-secret";
    private static final String ROOTS_SERVICE_ACCOUNT = "pickuprootsvc";
    private static final String ROOTS_SERVICE_SECRET = "pickup-root-service-secret";

    /** What the console asks for unless configured otherwise, and the most RustFS grants. */
    private static final Duration CONSOLE_SESSION = Duration.ofHours(12);

    private static final String ROOT = RustFsSupport.rootCredentials().accessKeyId();

    private boolean rootHasServiceAccount;
    private RustFsLookup lookup;
    /** The same RustFS, in an install that lets root sign in. */
    private RustFsLookup lookupNamingRoot;

    private ConsoleAccountLookup accountLookup;

    private UserIdentityService identities;
    private FederatedConnectionService federatedConnections;
    private ConsoleSessionPickupService pickups;

    @BeforeAll
    void createTheUsers() {
        try (RustFsAdmin root = RustFsSupport.rootAdmin(rustFs)) {
            assertOk(root.addPolicy(LOOKUP_POLICY, RustFsAdmin.LOOKUP_POLICY_DOCUMENT));
            assertOk(root.addPolicy(READER, RustFsAdmin.bucketPolicy("pickup-reader-bucket")));
            assertOk(root.addUser(CAROL, CAROL_SECRET));
            assertOk(root.attachPolicyToUser(READER, CAROL));
            assertOk(root.addUser(ERIN, ERIN_SECRET));
            assertOk(root.attachPolicyToUser(READER, ERIN));
            assertOk(root.addServiceAccount(CAROL, CAROLS_SERVICE_ACCOUNT, CAROLS_SERVICE_SECRET));
            // RustFS may not let root have a service account at all; then there is none to try.
            rootHasServiceAccount = root.addServiceAccount(ROOT, ROOTS_SERVICE_ACCOUNT, ROOTS_SERVICE_SECRET)
                            .status()
                    == 200;
        }
        BridgeSettings bridge = bridge();
        // The lookup's token goes only to a listed storage host, as in production.
        var endpoints = new StorageEndpointPolicy(
                true, List.of(URI.create(RustFsSupport.endpoint(rustFs)).getHost()));
        lookup =
                new RustFsLookup(bridge, endpoints, signer, new TradedKeys(endpoints, clock, new RustFsStorageFacts()));
        lookupNamingRoot = new RustFsLookup(
                TestBridgeSettings.reading(bridge.lookup(), new BridgeSettings.Root(ROOT, "readwrite")),
                endpoints,
                signer,
                new TradedKeys(endpoints, clock, new RustFsStorageFacts()));
        accountLookup = new ConsoleAccountLookup(bridge, new StorageEndpointPolicy(true));
    }

    @AfterAll
    void closeClients() {
        if (lookup != null) {
            lookup.close();
        }
        if (lookupNamingRoot != null) {
            lookupNamingRoot.close();
        }
        if (accountLookup != null) {
            accountLookup.close();
        }
    }

    @BeforeEach
    void pickupsWithTheGroupRuleHolding() {
        identities = mock(UserIdentityService.class);
        federatedConnections = mock(FederatedConnectionService.class);
        User user = new User();
        user.setId(42L);
        when(identities.findOrRegister(anyString(), anyString())).thenReturn(user);
        pickups = pickupsReading(lookup);
    }

    private ConsoleSessionPickupService pickupsReading(RustFsLookup users) {
        return new ConsoleSessionPickupService(
                new RustFsConsoleSessionOwnerCheck(accountLookup, users, new WholeConsoleSessionCheck()),
                users,
                new FederatedAccessCheck(users),
                identities,
                federatedConnections);
    }

    private BridgeSettings bridge() {
        return TestBridgeSettings.reading(
                new BridgeSettings.Lookup(RustFsSupport.endpoint(rustFs), LOOKUP_POLICY, Duration.ofMinutes(5)));
    }

    /** The console's Key Login, as v0.1.41 does it. */
    private Credentials keyLogin(AwsBasicCredentials key) {
        return assumeRole(key, null);
    }

    /** {@code AssumeRole} with the user's own key, narrowed by {@code inlinePolicy} when it is set. */
    private Credentials assumeRole(AwsBasicCredentials key, String inlinePolicy) {
        try (StsClient sts = StsClient.builder()
                .endpointOverride(URI.create(RustFsSupport.endpoint(rustFs)))
                .region(S3ClientProvider.DEFAULT_REGION)
                .credentialsProvider(StaticCredentialsProvider.create(key))
                .httpClientBuilder(GuardedHttp.clientBuilder(new StorageEndpointPolicy(true)))
                .build()) {
            return sts.assumeRole(request -> request.roleArn("arn:aws:iam::*:role/Admin")
                            .roleSessionName("console")
                            .durationSeconds((int) CONSOLE_SESSION.toSeconds())
                            .policy(inlinePolicy))
                    .credentials();
        }
    }

    private static ConsoleSession asThePagePostsIt(Credentials keys) {
        return new ConsoleSession(keys.accessKeyId(), keys.secretAccessKey(), keys.sessionToken(), keys.expiration());
    }

    @Test
    void aKeyLoginSessionLastsTwelveHours() {
        Credentials keys = keyLogin(AwsBasicCredentials.create(CAROL, CAROL_SECRET));

        assertThat(Duration.between(Instant.now(), keys.expiration()))
                .isBetween(CONSOLE_SESSION.minusMinutes(2), CONSOLE_SESSION);
    }

    @Test
    void rustFsNamesTheUserWhoseSessionItIs() {
        ConsoleSession session = asThePagePostsIt(keyLogin(AwsBasicCredentials.create(CAROL, CAROL_SECRET)));

        assertThat(accountLookup.accountOf(session)).isEqualTo(CAROL);
    }

    @Test
    void aConsoleUserSignsInToTheirIdentityAndConnection() {
        Credentials keys = keyLogin(AwsBasicCredentials.create(CAROL, CAROL_SECRET));

        var signedIn = pickups.pickUp(asThePagePostsIt(keys), Instant.now());

        assertThat(signedIn.userId()).isEqualTo(42L);
        assertThat(signedIn.username()).isEqualTo(CAROL);
        // The token's own exp, which RustFS sets to the keys' expiry, to the second.
        assertThat(signedIn.endsAt()).isBetween(keys.expiration().minusSeconds(1), keys.expiration());
        verify(identities).findOrRegister(lookup.identityIssuer(), CAROL);
        verify(federatedConnections).findOrCreate(42L, lookup.identityIssuer());
    }

    // RustFS reports the user's whole policy in accountinfo for such a key too; its token says otherwise.
    @Test
    void aKeyNarrowedByAPolicyOfItsOwnIsRefused() {
        Credentials narrowed = assumeRole(
                AwsBasicCredentials.create(CAROL, CAROL_SECRET), RustFsAdmin.bucketPolicy("pickup-reader-bucket"));

        assertRefused(asThePagePostsIt(narrowed), Refusal.NOT_A_CONSOLE_SESSION);
    }

    // The token is read without being verified here, so RustFS must refuse one edited to drop the policy.
    @Test
    void aNarrowedKeyWhoseTokenIsEditedIsRefused() {
        Credentials narrowed = assumeRole(
                AwsBasicCredentials.create(CAROL, CAROL_SECRET), RustFsAdmin.bucketPolicy("pickup-reader-bucket"));
        String[] parts = narrowed.sessionToken().split("\\.");
        String withoutPolicy = parts[0] + "."
                + Base64Url.encode(("{\"parent\":\"" + CAROL + "\",\"exp\":"
                                + narrowed.expiration().getEpochSecond() + "}")
                        .getBytes(StandardCharsets.UTF_8))
                + "." + parts[2];
        var edited = new ConsoleSession(
                narrowed.accessKeyId(), narrowed.secretAccessKey(), withoutPolicy, narrowed.expiration());

        assertRefused(edited, Refusal.CONSOLE_SESSION_REFUSED);
    }

    // A service account's own long-term keys with a made-up token naming its user must not pass.
    @Test
    void aServiceAccountsKeysWithAMadeUpTokenAreRefused() {
        String madeUp = madeUpToken();
        var session = new ConsoleSession(
                CAROLS_SERVICE_ACCOUNT,
                CAROLS_SERVICE_SECRET,
                madeUp,
                Instant.now().plusSeconds(3600));
        assertThatThrownBy(() -> pickups.pickUp(session, Instant.now()))
                .isInstanceOfSatisfying(
                        PickupRefusedException.class,
                        refused -> assertThat(refused.getRefusal())
                                .as("refused as: %s", refused.getMessage())
                                .isEqualTo(Refusal.NOT_A_CONSOLE_SESSION));
        verify(identities, never()).findOrRegister(anyString(), anyString());
    }

    private static String madeUpToken() {
        return TestRustFsSessionTokens.withClaims("{\"parent\":\"" + CAROL + "\",\"exp\":4102444800}");
    }

    // Long-term keys are not a console session either, whatever token comes with them.
    @Test
    void aUsersOwnKeysWithAMadeUpTokenAreRefused() {
        var session = new ConsoleSession(
                CAROL, CAROL_SECRET, madeUpToken(), Instant.now().plusSeconds(3600));

        // RustFS refuses a user's own keys sent with a token it did not issue.
        assertRefused(session, Refusal.CONSOLE_SESSION_REFUSED);
    }

    @Test
    void aSessionWithAWrongSecretIsRefused() {
        Credentials keys = keyLogin(AwsBasicCredentials.create(CAROL, CAROL_SECRET));
        var forged = new ConsoleSession(
                keys.accessKeyId(),
                "not-the-secret",
                keys.sessionToken(),
                Instant.now().plusSeconds(3600));

        assertRefused(forged, Refusal.CONSOLE_SESSION_REFUSED);
    }

    @Test
    void theRootUserIsRefusedWhileTheInstallDoesNotNameIt() {
        assertRefused(asThePagePostsIt(keyLogin(RustFsSupport.rootCredentials())), Refusal.NOT_A_CONSOLE_USER);
    }

    // RustFS names root's console session by root's access key, in account/info and in the token.
    @Test
    void theRootUserSignsInWhenTheInstallNamesIt() {
        Credentials keys = keyLogin(RustFsSupport.rootCredentials());

        var signedIn = pickupsReading(lookupNamingRoot).pickUp(asThePagePostsIt(keys), Instant.now());

        assertThat(signedIn.username()).isEqualTo(ROOT);
        assertThat(signedIn.endsAt()).isBetween(keys.expiration().minusSeconds(1), keys.expiration());
        verify(identities).findOrRegister(lookup.identityIssuer(), ROOT);
        verify(federatedConnections).findOrCreate(42L, lookup.identityIssuer());
    }

    // Keys derived from root must not sign in as root, even in an install that lets root sign in.
    @Test
    void aServiceAccountRootOwnsIsRefusedWhileRootSignsIn() {
        if (!rootHasServiceAccount) {
            return;
        }
        Credentials keys;
        try {
            keys = keyLogin(AwsBasicCredentials.create(ROOTS_SERVICE_ACCOUNT, ROOTS_SERVICE_SECRET));
        } catch (StsException refusedByRustFs) {
            return;
        }
        ConsoleSession session = asThePagePostsIt(keys);
        assertThatThrownBy(() -> pickupsReading(lookupNamingRoot).pickUp(session, Instant.now()))
                .isInstanceOf(PickupRefusedException.class);
        verify(identities, never()).findOrRegister(anyString(), anyString());
    }

    @Test
    void aServiceAccountIsRefused() {
        Credentials keys;
        try {
            keys = keyLogin(AwsBasicCredentials.create(CAROLS_SERVICE_ACCOUNT, CAROLS_SERVICE_SECRET));
        } catch (StsException refusedByRustFs) {
            // RustFS gives a service account no console session, so there is none to pick up.
            return;
        }
        ConsoleSession session = asThePagePostsIt(keys);
        assertThatThrownBy(() -> pickups.pickUp(session, Instant.now()))
                .as("RustFS names the service account's session %s", accountLookup.accountOf(session))
                .isInstanceOfSatisfying(
                        PickupRefusedException.class,
                        refused -> assertThat(refused.getRefusal()).isEqualTo(Refusal.NOT_A_CONSOLE_USER));
    }

    @Test
    void aUserDisabledSinceSigningInToTheConsoleIsRefused() {
        // RustFS gives a user with no policy, or a disabled one, no console session at all.
        ConsoleSession session = asThePagePostsIt(keyLogin(AwsBasicCredentials.create(ERIN, ERIN_SECRET)));
        try (RustFsAdmin root = RustFsSupport.rootAdmin(rustFs)) {
            assertOk(root.setUserStatus(ERIN, "disabled"));
        }

        assertThatThrownBy(() -> pickups.pickUp(session, Instant.now()))
                .isInstanceOfSatisfying(
                        PickupRefusedException.class,
                        refused -> assertThat(refused.getRefusal())
                                .as("RustFS answered: %s", refused.getMessage())
                                .isIn(Refusal.ACCESS_REVOKED, Refusal.CONSOLE_SESSION_REFUSED));
    }

    private void assertRefused(ConsoleSession session, Refusal refusal) {
        assertThatThrownBy(() -> pickups.pickUp(session, Instant.now()))
                .isInstanceOfSatisfying(
                        PickupRefusedException.class,
                        refused -> assertThat(refused.getRefusal()).isEqualTo(refusal));
        verify(identities, never()).findOrRegister(anyString(), anyString());
        verify(federatedConnections, never()).findOrCreate(anyLong(), anyString());
    }

    private static void assertOk(RustFsAdmin.Answer answer) {
        assertThat(answer.status()).as(answer.body()).isEqualTo(200);
    }
}
