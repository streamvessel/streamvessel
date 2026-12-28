package com.streamvessel.be.ee.integration.rustfs;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.streamvessel.be.ee.provider.signer.TokenPurpose;
import java.util.List;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import software.amazon.awssdk.auth.credentials.AwsSessionCredentials;
import software.amazon.awssdk.core.sync.RequestBody;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.S3Exception;
import software.amazon.awssdk.services.sts.model.AssumeRoleWithWebIdentityRequest;
import software.amazon.awssdk.services.sts.model.Credentials;

/**
 * What a user's traded keys may do in bridge mode: which policy variable names the user in a traded
 * session, and whether an inline session policy on the trade caps what the token's policies grant.
 */
class TradedKeyRightsIT extends AbstractBridgeModeIT {

    private static final String HOMES = "traded-homes";
    private static final String CAROL = "traded-rights-carol";

    private static final String BY_USERID = "home-by-userid";
    private static final String BY_USERNAME = "home-by-username";
    private static final String LOOKUP = "rights-lookup-only";
    private static final String ALL_HOMES = "all-homes";

    /** Every S3 action on everything, and nothing else: the cap on every user trade. */
    private static final String S3_ONLY = """
            {"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":["s3:*"],"Resource":["arn:aws:s3:::*"]}]}""";

    @BeforeAll
    void createBucketAndPolicies() {
        try (RustFsAdmin root = RustFsSupport.rootAdmin(rustFs);
                S3Client rootS3 = RustFsSupport.rootS3(rustFs)) {
            rootS3.createBucket(create -> create.bucket(HOMES));
            assertOk(root.addPolicy(BY_USERID, homePolicy("${aws:userid}")));
            assertOk(root.addPolicy(BY_USERNAME, homePolicy("${aws:username}")));
            assertOk(root.addPolicy(LOOKUP, RustFsAdmin.LOOKUP_POLICY_DOCUMENT));
            assertOk(root.addPolicy(ALL_HOMES, RustFsAdmin.bucketPolicy(HOMES)));
            assertOk(root.addUser(CAROL, "traded-rights-carol-secret"));
        }
    }

    /** Read and write inside {@code homes/<variable>/}, and nowhere else. */
    private static String homePolicy(String variable) {
        return """
                {"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":["s3:PutObject","s3:GetObject"],
                "Resource":["arn:aws:s3:::%s/%s/*"]}]}""".formatted(HOMES, variable);
    }

    @Test
    void awsUseridNamesTheTokensSubject() {
        try (S3Client carol = s3(trade(CAROL, BY_USERID, null))) {
            carol.putObject(put -> put.bucket(HOMES).key(CAROL + "/by-userid.txt"), RequestBody.fromString("hi"));
            assertDenied(() -> carol.putObject(
                    put -> put.bucket(HOMES).key("someone-else/by-userid.txt"), RequestBody.fromString("hi")));
        }
    }

    @Test
    void awsUsernameDoesNotNameTheTokensSubject() {
        try (S3Client carol = s3(trade(CAROL, BY_USERNAME, null))) {
            assertDenied(() -> carol.putObject(
                    put -> put.bucket(HOMES).key(CAROL + "/by-username.txt"), RequestBody.fromString("hi")));
        }
    }

    @Test
    void withoutACapAnAdminPolicyInTheTokenReadsUsers() {
        Credentials keys = trade(CAROL, List.of(LOOKUP, ALL_HOMES), null);
        try (RustFsAdmin admin = adminWith(keys)) {
            assertThat(admin.userInfo(CAROL).status()).isEqualTo(200);
        }
    }

    @Test
    void anS3OnlyInlinePolicyKeepsTheKeysOffTheAdminApi() {
        Credentials keys = trade(CAROL, List.of(LOOKUP, ALL_HOMES), S3_ONLY);
        try (RustFsAdmin admin = adminWith(keys)) {
            RustFsAdmin.Answer refused = admin.userInfo(CAROL);
            assertThat(refused.status()).as(refused.body()).isEqualTo(403);
        }
        // The cap narrows, it does not take away what S3 rights the token's policies grant.
        try (S3Client capped = s3(keys)) {
            capped.putObject(put -> put.bucket(HOMES).key("capped.txt"), RequestBody.fromString("hi"));
        }
    }

    @Test
    void anInlinePolicyCannotAddRightsTheTokensPoliciesLack() {
        // The token names only carol's own folder; the inline policy allows every bucket action.
        try (S3Client carol = s3(trade(CAROL, BY_USERID, S3_ONLY))) {
            assertDenied(() -> carol.putObject(
                    put -> put.bucket(HOMES).key("someone-else/widened.txt"), RequestBody.fromString("hi")));
        }
    }

    // What the console's root gets when the install names it (provider.bridge.root): the built-in
    // readwrite policy, so every bucket's files and none of the admin API. Root's name is only the subject.
    @Test
    void rootsTradedKeysHoldReadwriteAndNotRootsOwnRights() {
        Credentials keys = trade(RustFsSupport.rootCredentials().accessKeyId(), "readwrite", null);
        try (S3Client root = s3(keys)) {
            assertThat(root.listBuckets().buckets())
                    .anyMatch(bucket -> bucket.name().equals(HOMES));
            root.putObject(put -> put.bucket(HOMES).key("by-root.txt"), RequestBody.fromString("hi"));
        }
        try (RustFsAdmin admin = adminWith(keys)) {
            RustFsAdmin.Answer refused = admin.userInfo(CAROL);
            assertThat(refused.status()).as(refused.body()).isEqualTo(403);
        }
    }

    private Credentials trade(String subject, String policy, String inlinePolicy) {
        return trade(subject, List.of(policy), inlinePolicy);
    }

    private Credentials trade(String subject, List<String> policies, String inlinePolicy) {
        String token = signer.sign(subject, policies, TokenPurpose.USER_REQUEST).token();
        AssumeRoleWithWebIdentityRequest request = RustFsSupport.tradeRequest(token);
        if (inlinePolicy != null) {
            request = request.toBuilder().policy(inlinePolicy).build();
        }
        return trade(request);
    }

    private S3Client s3(Credentials keys) {
        return RustFsSupport.s3(
                rustFs, AwsSessionCredentials.create(keys.accessKeyId(), keys.secretAccessKey(), keys.sessionToken()));
    }

    private static void assertOk(RustFsAdmin.Answer answer) {
        assertThat(answer.status()).as(answer.body()).isEqualTo(200);
    }

    private static void assertDenied(Runnable call) {
        assertThatThrownBy(call::run)
                .isInstanceOfSatisfying(
                        S3Exception.class,
                        refused -> assertThat(refused.awsErrorDetails().errorCode())
                                .isEqualTo("AccessDenied"));
    }
}
