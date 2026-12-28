package com.streamvessel.be.ee.integration.rustfs;

import static com.streamvessel.be.ee.integration.rustfs.RustFsSupport.CLIENT_ID;
import static com.streamvessel.be.ee.integration.rustfs.RustFsSupport.GROUPS_CLAIM;
import static com.streamvessel.be.ee.integration.rustfs.RustFsSupport.POLICY_CLAIM;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.catchThrowableOfType;

import com.nimbusds.jwt.JWTClaimsSet;
import com.nimbusds.jwt.SignedJWT;
import com.streamvessel.be.ee.provider.rustfs.RustFsStorageFacts;
import com.streamvessel.be.ee.provider.signer.SigningKey;
import com.streamvessel.be.ee.provider.signer.TestSigningKeys;
import com.streamvessel.be.ee.provider.signer.TokenPurpose;
import java.text.ParseException;
import java.time.Duration;
import java.time.Instant;
import java.util.Date;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.MethodOrderer;
import org.junit.jupiter.api.Order;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestMethodOrder;
import software.amazon.awssdk.auth.credentials.AwsSessionCredentials;
import software.amazon.awssdk.core.sync.RequestBody;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.Bucket;
import software.amazon.awssdk.services.s3.model.S3Exception;
import software.amazon.awssdk.services.sts.model.Credentials;
import software.amazon.awssdk.services.sts.model.StsException;

/**
 * The provider console's key trade (A′) with Stream Vessel's own token signer, against
 * a real RustFS. This install runs in bridge mode on a fixed port and serves the issuer; RustFS
 * discovers it through {@code host.testcontainers.internal}, fetches its JWKS and trades the tokens
 * it signs for keys carrying only the rights the token names.
 *
 * Also pinned: RustFS grants whatever policy a token names, built-in ones included, and refuses the
 * whole trade when one name does not resolve; it checks {@code aud}; a RustFS group named in a
 * token grants that group's policies, which is why the signer never writes a {@code groups} claim;
 * a key published ahead signs without RustFS fetching again, and a key RustFS has not seen is
 * fetched on its first token, so rotating needs no RustFS restart.
 */
@TestMethodOrder(MethodOrderer.OrderAnnotation.class)
class ProviderWebIdentityTradeIT extends AbstractBridgeModeIT {
    /** RustFS fetches the JWKS again at most this often per provider. */
    private static final Duration JWKS_REFRESH_COOLDOWN = new RustFsStorageFacts().jwksRefreshCooldown();

    private static final String GRANTED_BUCKET = "trade-granted";
    private static final String OTHER_BUCKET = "trade-other";

    /** The user's policy; the token names it as RustFS does. */
    private static final String USER_POLICY = "trade-rw";

    private static final String LEGACY_GROUP = "trade-legacy-admins";

    private String firstKey;

    private String publishedAhead;

    /** The last moment RustFS may have fetched the JWKS, which starts its refresh cooldown. */
    private Instant lastJwksFetch;

    @Override
    void publishBeforeRustFsStarts() {
        // Published before RustFS first fetches the JWKS, signing ten minutes on.
        TestSigningKeys.addNext(keyring, clock.instant().plus(Duration.ofMinutes(10)));
        List<SigningKey> both = signingKeys.findAllByOrderByGenerationAsc();
        firstKey = both.getFirst().getKeyId();
        publishedAhead = both.getLast().getKeyId();
    }

    @BeforeAll
    void createPoliciesAndGroup() {
        lastJwksFetch = rustFsStarted;
        try (RustFsAdmin root = RustFsSupport.rootAdmin(rustFs);
                S3Client rootS3 = RustFsSupport.rootS3(rustFs)) {
            rootS3.createBucket(create -> create.bucket(GRANTED_BUCKET));
            rootS3.createBucket(create -> create.bucket(OTHER_BUCKET));
            assertThat(root.addPolicy(USER_POLICY, RustFsAdmin.bucketPolicy(GRANTED_BUCKET))
                            .status())
                    .isEqualTo(200);
            // A group made the ordinary way, holding a built-in policy.
            assertThat(root.addUser("trade-legacy-member", "trade-legacy-secret")
                            .status())
                    .isEqualTo(200);
            assertThat(root.addGroupMembers(LEGACY_GROUP, List.of("trade-legacy-member"))
                            .status())
                    .isEqualTo(200);
            assertThat(root.attachPolicyToGroup("readwrite", LEGACY_GROUP).status())
                    .isEqualTo(200);
        }
        // RustFS refuses every token with the same 403 when it never reached the issuer, so a
        // refusal below means something only once a good token is known to trade.
        trade(signed("alice"));
    }

    @Test
    @Order(1)
    void tradesASignedTokenForKeysWithOnlyTheRightsItNames() {
        Credentials keys = trade(signed("alice"));

        assertThat(keys.accessKeyId()).isNotBlank();
        assertThat(keys.sessionToken()).isNotBlank();
        assertThat(keys.expiration()).isAfter(Instant.now());
        try (S3Client traded = s3(keys)) {
            traded.putObject(put -> put.bucket(GRANTED_BUCKET).key("alice.txt"), RequestBody.fromString("hi"));
            assertThat(traded.getObjectAsBytes(get -> get.bucket(GRANTED_BUCKET).key("alice.txt"))
                            .asUtf8String())
                    .isEqualTo("hi");
            assertThatThrownBy(() -> traded.putObject(
                            put -> put.bucket(OTHER_BUCKET).key("alice.txt"), RequestBody.fromString("hi")))
                    .isInstanceOfSatisfying(
                            S3Exception.class,
                            refused -> assertThat(refused.awsErrorDetails().errorCode())
                                    .isEqualTo("AccessDenied"));
            // RustFS lists only the buckets a key may see.
            assertThat(traded.listBuckets().buckets()).extracting(Bucket::name).containsExactly(GRANTED_BUCKET);
        }
    }

    @Test
    @Order(2)
    void aKeyPublishedAheadSignsWithoutRustFsFetchingAgain() throws ParseException {
        assertThat(keyIdOf(signed("alice"))).isEqualTo(firstKey);
        clock.advance(Duration.ofMinutes(10));

        String token = signed("alice");
        assertThat(keyIdOf(token)).isEqualTo(publishedAhead);
        // RustFS has had this key since it booted; no fetch is needed, so no cooldown applies.
        trade(token);

        // Once no token of the first key can still be valid (a token lifetime and a minute's grace), it
        // leaves the JWKS.
        clock.advance(Duration.ofMinutes(6));
        TestSigningKeys.rotate(keyring);
        assertThat(TestSigningKeys.published(keyring).getKeys())
                .extracting(key -> key.getKeyID())
                .containsExactly(publishedAhead);
    }

    @Test
    @Order(3)
    void refusesTheWholeTradeWhenOneNamedPolicyDoesNotExist() {
        // Why the caller names only policies it has just read from RustFS.
        assertRefused(
                signedByTheSignersKey(claims("alice")
                        .claim(POLICY_CLAIM, List.of(USER_POLICY, "trade-missing"))
                        .build()),
                400,
                "InvalidRequest",
                RustFsStorageFacts.POLICY_NOT_RESOLVED);
    }

    @Test
    @Order(4)
    void grantsABuiltInPolicyATokenNames() {
        // No claim prefix caps what a token can name: "readwrite" is RustFS's own, granted as named.
        // So whoever holds the signing key can mint any policy (ee/docs/design-notes/provider-token-signer.md).
        Credentials keys = trade(signer.sign("alice", List.of("readwrite"), TokenPurpose.USER_REQUEST)
                .token());

        try (S3Client traded = s3(keys)) {
            traded.putObject(put -> put.bucket(OTHER_BUCKET).key("readwrite.txt"), RequestBody.fromString("hi"));
            assertThat(traded.headObject(head -> head.bucket(OTHER_BUCKET).key("readwrite.txt"))
                            .contentLength())
                    .isEqualTo(2L);
        }
    }

    @Test
    @Order(5)
    void refusesATokenNamingNothing() {
        assertRefused(
                signedByTheSignersKey(claims("nobody").build()), 400, "InvalidArgument", "no policies are available");
    }

    @Test
    @Order(6)
    void aGroupInTheTokenGrantsItsOwnPolicies() {
        // Why the signer never writes a groups claim: a token naming an existing RustFS group gets
        // that group's policies, here the built-in "readwrite", although the policy claim names none.
        Credentials keys = trade(signedByTheSignersKey(
                claims("mallory").claim(GROUPS_CLAIM, List.of(LEGACY_GROUP)).build()));

        try (S3Client traded = s3(keys)) {
            traded.putObject(put -> put.bucket(OTHER_BUCKET).key("mallory.txt"), RequestBody.fromString("hi"));
            assertThat(traded.headObject(head -> head.bucket(OTHER_BUCKET).key("mallory.txt"))
                            .contentLength())
                    .isEqualTo(2L);
        }
    }

    @Test
    @Order(7)
    void refusesATokenForAnotherAudience() {
        assertTokenRejected(
                signedByTheSignersKey(claims("alice")
                        .claim(POLICY_CLAIM, List.of(USER_POLICY))
                        .audience("someone-else")
                        .build()),
                "audience");
    }

    @Test
    @Order(8)
    void refusesATokenThatAlsoNamesAnUntrustedAudience() {
        assertTokenRejected(
                signedByTheSignersKey(claims("alice")
                        .claim(POLICY_CLAIM, List.of(USER_POLICY))
                        .audience(List.of(CLIENT_ID, "someone-else"))
                        .build()),
                "audience");
    }

    @Test
    @Order(9)
    void refusesATokenSignedWithAnotherKey() {
        // A signature RustFS cannot check makes it fetch the JWKS again, once a minute at most.
        assertTokenRejected(TestSigningKeys.sign(claimsNaming(USER_POLICY), TestSigningKeys.newKey()), "signature");
        lastJwksFetch = Instant.now();
    }

    @Test
    @Order(10)
    void aKeyRustFsHasNotSeenIsFetchedOnItsFirstToken() throws Exception {
        // Out of the cooldown the last fetch started, a token whose key RustFS does not hold makes it
        // fetch the JWKS again: rotation needs no RustFS restart.
        Duration cooldownLeft =
                Duration.between(Instant.now(), lastJwksFetch.plus(JWKS_REFRESH_COOLDOWN.plusSeconds(2)));
        if (cooldownLeft.isPositive()) {
            Thread.sleep(cooldownLeft.toMillis());
        }
        TestSigningKeys.addNext(keyring, clock.instant());
        String token = signed("alice");
        assertThat(keyIdOf(token)).isNotIn(firstKey, publishedAhead);

        trade(token);
    }

    /** Alice's token from the signer, naming her one policy. */
    private String signed(String subject) {
        return signer.sign(subject, List.of(USER_POLICY), TokenPurpose.USER_REQUEST)
                .token();
    }

    /** The claims the signer writes, for a token it never would sign. */
    private static JWTClaimsSet.Builder claims(String subject) {
        Instant now = Instant.now();
        return new JWTClaimsSet.Builder()
                .issuer(ISSUER)
                .audience(CLIENT_ID)
                .subject(subject)
                .issueTime(Date.from(now))
                .expirationTime(Date.from(now.plus(Duration.ofMinutes(5))))
                .jwtID(UUID.randomUUID().toString());
    }

    private static JWTClaimsSet claimsNaming(String policy) {
        return claims("alice").claim(POLICY_CLAIM, List.of(policy)).build();
    }

    private String signedByTheSignersKey(JWTClaimsSet claims) {
        return TestSigningKeys.sign(claims, TestSigningKeys.signingNow(keyring));
    }

    private static String keyIdOf(String token) throws ParseException {
        return SignedJWT.parse(token).getHeader().getKeyID();
    }

    private Credentials trade(String token) {
        return trade(RustFsSupport.tradeRequest(token));
    }

    /** Refused because the token was checked and found wrong in the way the test names. */
    private void assertTokenRejected(String token, String reason) {
        assertRefused(token, 403, "AccessDenied", reason);
    }

    private void assertRefused(String token, int status, String errorCode, String reason) {
        StsException refused = catchThrowableOfType(
                StsException.class, () -> sts.assumeRoleWithWebIdentity(RustFsSupport.tradeRequest(token)));
        assertThat(refused).as("the trade was refused").isNotNull();
        assertThat(refused.statusCode()).as(refused.getMessage()).isEqualTo(status);
        assertThat(refused.awsErrorDetails().errorCode())
                .as(refused.getMessage())
                .isEqualTo(errorCode);
        assertThat(refused.awsErrorDetails().errorMessage())
                .as(refused.getMessage())
                .containsIgnoringCase(reason);
    }

    private S3Client s3(Credentials keys) {
        return RustFsSupport.s3(
                rustFs, AwsSessionCredentials.create(keys.accessKeyId(), keys.secretAccessKey(), keys.sessionToken()));
    }
}
