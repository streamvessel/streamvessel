package com.streamvessel.be.ee.integration.rustfs;

import static org.assertj.core.api.Assertions.assertThat;

import com.nimbusds.jose.util.JSONObjectUtils;
import com.streamvessel.be.ee.provider.rustfs.lookup.RustFsLookup;
import com.streamvessel.be.ee.provider.signer.TokenPurpose;
import java.text.ParseException;
import java.util.List;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import software.amazon.awssdk.services.sts.model.Credentials;

/**
 * Keys traded for a token the signer signs for Stream Vessel itself, naming a read-only admin
 * policy, may read RustFS users and groups, and nothing else. A token naming only a bucket policy
 * gets no admin rights, so the rights come from the policy the token names.
 */
class LookupWithTradedKeysIT extends AbstractBridgeModeIT {

    private static final String LOOKUP_POLICY = "lookup-only";

    private static final String BUCKET_POLICY = "traded-bucket-only";

    private static final String CAROL = "traded-carol";
    private static final String TEAM = "traded-team";

    @BeforeAll
    void createPoliciesAndCarol() {
        try (RustFsAdmin root = RustFsSupport.rootAdmin(rustFs)) {
            assertOk(root.addPolicy(LOOKUP_POLICY, RustFsAdmin.LOOKUP_POLICY_DOCUMENT));
            assertOk(root.addPolicy(BUCKET_POLICY, RustFsAdmin.bucketPolicy("traded-bucket")));
            assertOk(root.addUser(CAROL, "traded-carol-secret"));
            assertOk(root.attachPolicyToUser("readwrite", CAROL));
            assertOk(root.addGroupMembers(TEAM, List.of(CAROL)));
        }
    }

    @Test
    void keysTradedForALookupPolicyReadUsersAndGroups() throws ParseException {
        try (RustFsAdmin traded = adminWith(trade(LOOKUP_POLICY))) {
            RustFsAdmin.Answer carol = traded.userInfo(CAROL);
            assertOk(carol);
            var info = JSONObjectUtils.parse(carol.body());
            assertThat(info.get("status")).isEqualTo("enabled");
            assertThat(info.get("policyName")).isEqualTo("readwrite");

            RustFsAdmin.Answer users = traded.listUsers();
            assertOk(users);
            assertThat(users.body()).contains(CAROL);

            RustFsAdmin.Answer groups = traded.listGroups();
            assertOk(groups);
            assertThat(groups.body()).contains(TEAM);

            RustFsAdmin.Answer team = traded.groupInfo(TEAM);
            assertOk(team);
            assertThat(team.body()).contains(CAROL);
        }
    }

    @Test
    void keysTradedForALookupPolicyAreRefusedEveryChange() {
        try (RustFsAdmin traded = adminWith(trade(LOOKUP_POLICY))) {
            assertForbidden(traded.addUser("traded-new-user", "traded-new-secret"));
            assertForbidden(traded.setUserStatus(CAROL, "disabled"));
            assertForbidden(traded.attachPolicyToUser("consoleAdmin", CAROL));
            assertForbidden(traded.addGroupMembers(TEAM, List.of(RustFsLookup.LOOKUP_SUBJECT)));
        }
    }

    @Test
    void keysTradedForOnlyABucketPolicyCannotReadUsers() {
        try (RustFsAdmin traded = adminWith(trade(BUCKET_POLICY))) {
            assertForbidden(traded.userInfo(CAROL));
            assertForbidden(traded.listUsers());
        }
    }

    private Credentials trade(String policy) {
        String token = signer.sign(RustFsLookup.LOOKUP_SUBJECT, List.of(policy), TokenPurpose.LOOKUP)
                .token();
        return trade(RustFsSupport.tradeRequest(token));
    }

    private static void assertOk(RustFsAdmin.Answer answer) {
        assertThat(answer.status()).as(answer.body()).isEqualTo(200);
    }

    /** Refused for want of the permission, not because the keys failed to sign in. */
    private static void assertForbidden(RustFsAdmin.Answer answer) {
        assertThat(answer.status()).as(answer.body()).isEqualTo(403);
        assertThat(answer.body()).contains("AccessDenied");
    }
}
