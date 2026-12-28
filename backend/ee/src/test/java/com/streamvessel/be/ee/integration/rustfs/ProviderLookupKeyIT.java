package com.streamvessel.be.ee.integration.rustfs;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.nimbusds.jose.util.JSONObjectUtils;
import java.text.ParseException;
import java.util.List;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import software.amazon.awssdk.auth.credentials.AwsBasicCredentials;
import software.amazon.awssdk.core.sync.RequestBody;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.S3Exception;

/**
 * The lookup-only RustFS key the provider console holds (A′): before each trade it checks that
 * the user is still active, so it may read users and groups and nothing else. Against a real RustFS,
 * it reads them and is refused every bucket and every change.
 */
class ProviderLookupKeyIT {

    private static final String LOOKUP_KEY = "lookup-key";
    private static final String LOOKUP_SECRET = "lookup-key-secret";
    private static final String LOOKUP_POLICY = "lookup-only";
    private static final String BUCKET = "lookup-bucket";
    private static final String USER = "lookup-carol";
    private static final String GROUP = "lookup-team";

    private static final String LOOKUP_POLICY_DOCUMENT = """
            {"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":[
            "admin:ListUsers","admin:GetUser","admin:ListGroups","admin:GetGroup"]}]}""";

    private static RustFsAdmin lookup;
    private static S3Client lookupS3;

    @BeforeAll
    static void createTheKeyAndSomethingToLookUp() {
        RustFsAdmin root = RustFsSupport.rootAdmin();
        assertOk(root.addPolicy(LOOKUP_POLICY, LOOKUP_POLICY_DOCUMENT));
        assertOk(root.addUser(LOOKUP_KEY, LOOKUP_SECRET));
        assertOk(root.attachPolicyToUser(LOOKUP_POLICY, LOOKUP_KEY));
        assertOk(root.addUser(USER, "lookup-carol-secret"));
        assertOk(root.addGroupMembers(GROUP, List.of(USER)));
        S3Client rootS3 = RustFsSupport.rootS3();
        rootS3.createBucket(create -> create.bucket(BUCKET));
        rootS3.putObject(put -> put.bucket(BUCKET).key("carol.txt"), RequestBody.fromString("carol"));
        lookup = new RustFsAdmin(RustFsSupport.endpoint(), LOOKUP_KEY, LOOKUP_SECRET);
        lookupS3 = RustFsSupport.s3(AwsBasicCredentials.create(LOOKUP_KEY, LOOKUP_SECRET));
    }

    @AfterAll
    static void closeClients() {
        if (lookup != null) {
            lookup.close();
        }
        if (lookupS3 != null) {
            lookupS3.close();
        }
    }

    @Test
    void readsUsersAndGroups() throws ParseException {
        RustFsAdmin.Answer users = lookup.listUsers();
        assertOk(users);
        assertThat(users.body()).contains(USER);
        RustFsAdmin.Answer carol = lookup.userInfo(USER);
        assertOk(carol);
        assertThat(JSONObjectUtils.parse(carol.body()).get("status")).isEqualTo("enabled");
        RustFsAdmin.Answer groups = lookup.listGroups();
        assertOk(groups);
        assertThat(groups.body()).contains(GROUP);
        RustFsAdmin.Answer team = lookup.groupInfo(GROUP);
        assertOk(team);
        assertThat(team.body()).contains(USER);
    }

    @Test
    void isRefusedEveryBucket() {
        assertRefused(() -> lookupS3.listBuckets());
        assertRefused(() -> lookupS3.listObjectsV2(list -> list.bucket(BUCKET)));
        assertRefused(() -> lookupS3.getObjectAsBytes(get -> get.bucket(BUCKET).key("carol.txt")));
        assertRefused(
                () -> lookupS3.putObject(put -> put.bucket(BUCKET).key("lookup.txt"), RequestBody.fromString("no")));
        assertRefused(
                () -> lookupS3.deleteObject(delete -> delete.bucket(BUCKET).key("carol.txt")));
        assertRefused(() -> lookupS3.createBucket(create -> create.bucket("lookup-made")));
    }

    @Test
    void isRefusedEveryChange() throws ParseException {
        assertForbidden(lookup.addUser("lookup-new-user", "lookup-new-secret"));
        assertForbidden(lookup.setUserStatus(USER, "disabled"));
        assertForbidden(lookup.removeUser(USER));
        assertForbidden(lookup.addPolicy("lookup-escalate", RustFsAdmin.bucketPolicy(BUCKET)));
        assertForbidden(lookup.attachPolicyToUser("readwrite", LOOKUP_KEY));
        assertForbidden(lookup.attachPolicyToGroup("readwrite", GROUP));
        assertForbidden(lookup.addGroupMembers(GROUP, List.of(LOOKUP_KEY)));
        // And nothing changed: carol is still there, enabled, and the key gained no group.
        RustFsAdmin.Answer carol = lookup.userInfo(USER);
        assertOk(carol);
        assertThat(JSONObjectUtils.parse(carol.body()).get("status")).isEqualTo("enabled");
        RustFsAdmin.Answer team = lookup.groupInfo(GROUP);
        assertOk(team);
        assertThat(team.body()).contains(USER).doesNotContain(LOOKUP_KEY);
    }

    private static void assertOk(RustFsAdmin.Answer answer) {
        assertThat(answer.status()).as(answer.body()).isEqualTo(200);
    }

    /** Refused for want of the permission, not because the key failed to sign in. */
    private static void assertForbidden(RustFsAdmin.Answer answer) {
        assertThat(answer.status()).as(answer.body()).isEqualTo(403);
        assertThat(answer.body()).contains("AccessDenied");
    }

    private static void assertRefused(Runnable call) {
        assertThatThrownBy(call::run).isInstanceOfSatisfying(S3Exception.class, refused -> {
            assertThat(refused.statusCode()).isEqualTo(403);
            assertThat(refused.awsErrorDetails().errorCode()).isEqualTo("AccessDenied");
        });
    }
}
